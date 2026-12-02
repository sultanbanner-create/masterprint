-- =====================================================================
--  Долги и платежи — схема базы для Supabase
--  Как применить: Supabase → SQL Editor → New query → вставить весь файл → Run.
--  Скрипт можно запускать повторно: он ничего не удаляет из данных.
-- =====================================================================

-- ---------- Долги ----------
create table if not exists public.debts (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title          text not null check (char_length(title) between 1 and 120),   -- кому / название
  purpose        text check (char_length(purpose) <= 500),                     -- для чего
  kind           text not null default 'monthly' check (kind in ('monthly', 'once')),
  currency       text not null default 'UZS' check (currency in ('UZS', 'USD', 'RUB', 'EUR')),
  total_amount   numeric(16, 2) not null default 0 check (total_amount >= 0),   -- вся сумма долга (0 = без лимита, напр. аренда)
  monthly_amount numeric(16, 2) not null default 0 check (monthly_amount >= 0), -- платёж в месяц
  due_day        smallint check (due_day between 1 and 31),                     -- день месяца для ежемесячных
  due_date       date,                                                          -- срок для разового долга
  start_date     date not null default current_date,                           -- платить начиная с
  end_date       date,                                                          -- последний платёж (необязательно)
  note           text check (char_length(note) <= 1000),
  archived       boolean not null default false,
  created_at     timestamptz not null default now(),
  constraint debts_kind_fields check (
       (kind = 'monthly' and due_day is not null and monthly_amount > 0)
    or (kind = 'once'    and due_date is not null and total_amount > 0)
  )
);

-- ---------- Платежи (история оплат) ----------
create table if not exists public.payments (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  debt_id    uuid not null references public.debts (id) on delete cascade,
  amount     numeric(16, 2) not null check (amount > 0),
  paid_on    date not null default current_date,
  period     text not null check (period ~ '^(\d{4}-(0[1-9]|1[0-2])|initial)$'),  -- за какой месяц: '2026-12' или 'initial' (выплачено раньше)
  note       text check (char_length(note) <= 500),
  created_at timestamptz not null default now()
);

-- ---------- Настройки пользователя (Telegram) ----------
create table if not exists public.profiles (
  user_id          uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  telegram_chat_id text check (telegram_chat_id ~ '^-?\d{3,20}$'),
  updated_at       timestamptz not null default now()
);

create index if not exists debts_user_idx    on public.debts (user_id);
create index if not exists payments_user_idx on public.payments (user_id);
create index if not exists payments_debt_idx on public.payments (debt_id);

-- ---------- Доступ: каждый видит и меняет только свои записи ----------
alter table public.debts    enable row level security;
alter table public.payments enable row level security;
alter table public.profiles enable row level security;

drop policy if exists "own debts" on public.debts;
create policy "own debts" on public.debts
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "own payments" on public.payments;
create policy "own payments" on public.payments
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and exists (select 1 from public.debts d where d.id = debt_id and d.user_id = (select auth.uid()))
  );

drop policy if exists "own profile" on public.profiles;
create policy "own profile" on public.profiles
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

revoke all on public.debts, public.payments, public.profiles from anon;
grant select, insert, update, delete on public.debts, public.payments, public.profiles to authenticated;
