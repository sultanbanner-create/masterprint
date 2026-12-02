-- =====================================================================
--  Напоминания в Telegram за 5 дней до платежа (необязательно)
--  Работают, даже когда сайт закрыт: база сама каждый день в 09:00
--  (по Ташкенту) проверяет платежи и пишет вам в Telegram.
--
--  Перед запуском:
--   1) Создайте бота у @BotFather в Telegram и скопируйте его токен.
--   2) Откройте своего бота и нажмите «Start» (иначе бот не сможет вам писать).
--   3) Узнайте свой chat ID у @userinfobot и впишите его на сайте:
--      «Настройки» → «Telegram».
--   4) Выполните ЧАСТЬ 1 (весь файл до «ЧАСТЬ 2») в Supabase → SQL Editor.
--   5) ЧАСТЬ 2: замените ВАШ_ТОКЕН_БОТА на токен и выполните только её.
-- =====================================================================

-- ===================== ЧАСТЬ 1: функции и расписание =====================
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

-- Отдельная схема, которую не видно через API сайта.
create schema if not exists private;
revoke all on schema private from public;

-- Какие платежи нужно сделать в указанный день и сколько осталось заплатить.
create or replace function private.debts_due_on(target date)
returns table (user_id uuid, debt_id uuid, title text, purpose text, currency text, amount numeric)
language sql stable
set search_path = public, private
as $$
  with paid as (
    select p.debt_id,
           sum(p.amount) as total_paid,
           coalesce(sum(p.amount) filter (where p.period = to_char(target, 'YYYY-MM')), 0) as period_paid
    from public.payments p
    group by p.debt_id
  ),
  due as (
    select d.user_id, d.id as debt_id, d.title, d.purpose, d.currency,
           case
             when d.kind = 'once' then
               d.total_amount - coalesce(pd.total_paid, 0)
             when d.total_amount > 0 then
               least(d.monthly_amount, d.total_amount - coalesce(pd.total_paid, 0) + coalesce(pd.period_paid, 0))
               - coalesce(pd.period_paid, 0)
             else
               d.monthly_amount - coalesce(pd.period_paid, 0)
           end as amount
    from public.debts d
    left join paid pd on pd.debt_id = d.id
    where not d.archived
      and (
        (d.kind = 'once' and d.due_date = target)
        or (
          d.kind = 'monthly'
          and least(d.due_day::int,
                    extract(day from date_trunc('month', target) + interval '1 month - 1 day')::int)
              = extract(day from target)::int
          and d.start_date <= target
          and (d.end_date is null or d.end_date >= target)
        )
      )
  )
  select * from due where amount > 0.005
$$;

create or replace function private.fmt_money(x numeric, cur text)
returns text
language sql immutable
as $$
  select replace(to_char(x, case when x = trunc(x) then 'FM999,999,999,990' else 'FM999,999,999,990.00' end), ',', ' ')
         || case cur when 'UZS' then ' сум' when 'USD' then ' $' when 'RUB' then ' ₽' when 'EUR' then ' €' else ' ' || cur end
$$;

-- Отправляет сообщения. Возвращает, скольким людям отправлено.
create or replace function private.send_telegram_reminders(days_ahead int default 5)
returns int
language plpgsql
security definer
set search_path = public, private
as $$
declare
  token  text;
  r      record;
  sent   int  := 0;
  target date := (now() at time zone 'Asia/Tashkent')::date + days_ahead;
  head   text;
begin
  select decrypted_secret into token
  from vault.decrypted_secrets where name = 'telegram_bot_token' limit 1;
  if token is null then
    raise warning 'Нет токена telegram_bot_token в Vault';
    return 0;
  end if;

  head := case
    when days_ahead = 0 then 'Сегодня день платежа:'
    else format('Через %s дн., %s, нужно заплатить:', days_ahead, to_char(target, 'DD.MM.YYYY'))
  end;

  for r in
    select pr.telegram_chat_id as chat_id,
           string_agg(
             format('• %s — %s%s', x.title, private.fmt_money(x.amount, x.currency),
                    coalesce(' (' || nullif(x.purpose, '') || ')', '')),
             E'\n' order by x.title
           ) as lines
    from private.debts_due_on(target) x
    join public.profiles pr on pr.user_id = x.user_id
    where pr.telegram_chat_id is not null
    group by pr.telegram_chat_id
  loop
    perform net.http_post(
      url  := 'https://api.telegram.org/bot' || token || '/sendMessage',
      body := jsonb_build_object('chat_id', r.chat_id, 'text', head || E'\n' || r.lines)
    );
    sent := sent + 1;
  end loop;

  return sent;
end $$;

revoke all on function private.debts_due_on(date)             from public;
revoke all on function private.fmt_money(numeric, text)        from public;
revoke all on function private.send_telegram_reminders(int)    from public;

-- Каждый день в 04:00 UTC = 09:00 в Ташкенте: напоминание за 5 дней.
select cron.schedule('dolgi-telegram-5d', '0 4 * * *', $$select private.send_telegram_reminders(5)$$);

-- Хотите ещё напоминание в сам день платежа — уберите «--» в начале строки ниже и запустите её:
-- select cron.schedule('dolgi-telegram-0d', '0 4 * * *', $$select private.send_telegram_reminders(0)$$);

-- Проверка прямо сейчас (пришлёт сообщение, если через 5 дней есть платёж):
-- select private.send_telegram_reminders(5);

-- ===================== ЧАСТЬ 2: токен бота =====================
-- Выполняйте отдельно, вставив свой токен. Повторный запуск обновит токен.
-- Токен хранится в зашифрованном хранилище Supabase Vault.
do $$
declare
  new_token text := 'ВАШ_ТОКЕН_БОТА';
  existing uuid;
begin
  if new_token = 'ВАШ_ТОКЕН_БОТА' then
    raise exception 'Замените ВАШ_ТОКЕН_БОТА на токен от @BotFather';
  end if;
  select id into existing from vault.secrets where name = 'telegram_bot_token';
  if existing is null then
    perform vault.create_secret(new_token, 'telegram_bot_token');
  else
    perform vault.update_secret(existing, new_token);
  end if;
end $$;
