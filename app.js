/* Долги и платежи — логика сайта. Без сборки: обычный JS + supabase-js с CDN. */
{
'use strict';

const REMIND = 5;                       // за сколько дней напоминать
const CFG_KEY = 'dolgi.supabase';
const MON = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const MON_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const CUR = {
  UZS: { sym: 'сум', after: true, dec: 0 },
  USD: { sym: '$', after: false, dec: 2 },
  RUB: { sym: '₽', after: true, dec: 2 },
  EUR: { sym: '€', after: true, dec: 2 },
};

const S = {
  sb: null, user: null, cfg: null,
  debts: [], pays: [], profile: null,
  sched: new Map(),
  month: null, tab: 'active', open: new Set(),
  loaded: false, loading: false, loadedAt: 0,
  signup: false, editing: null, payFor: null,
};

/* ---------- мелкие помощники ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const ym = d => ymd(d).slice(0, 7);
const parse = s => { if (!s) return null; const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d || 1); };
const dim = (y, m) => new Date(y, m + 1, 0).getDate();
const monthStart = d => new Date(d.getFullYear(), d.getMonth(), 1);
const addM = (d, n) => new Date(d.getFullYear(), d.getMonth() + n, 1);
const days = (a, b) => Math.round((b - a) / 864e5);
const fdate = (d, withYear) => `${d.getDate()} ${MON_GEN[d.getMonth()]}${withYear && d.getFullYear() !== today().getFullYear() ? ' ' + d.getFullYear() : ''}`;
const monthName = p => { if (p === 'initial') return 'выплачено раньше'; const d = parse(p + '-01'); return `${MON[d.getMonth()].toLowerCase()} ${d.getFullYear()}`; };

function plural(n, forms) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return forms[2];
  if (b > 1 && b < 5) return forms[1];
  if (b === 1) return forms[0];
  return forms[2];
}
function rel(n) {
  if (n === 0) return 'сегодня';
  if (n === 1) return 'завтра';
  if (n > 0) return `через ${n} ${plural(n, ['день', 'дня', 'дней'])}`;
  return `просрочено на ${-n} ${plural(-n, ['день', 'дня', 'дней'])}`;
}

const num = v => Math.round((Number(v) || 0) * 100) / 100;
function money(v, cur) {
  const c = CUR[cur] || { sym: cur, after: true, dec: 2 };
  const x = num(v);
  const frac = c.dec && Math.abs(x % 1) > 0.004 ? 2 : 0;
  const s = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: frac, maximumFractionDigits: frac }).format(x);
  return c.after ? `${s} ${c.sym}` : `${c.sym}${s}`;
}
function short(v, cur) {
  const x = num(v), c = CUR[cur] || { sym: cur, after: true };
  let s;
  if (x >= 1e6) s = (x / 1e6).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' млн';
  else if (x >= 1e4) s = Math.round(x / 1e3) + ' тыс';
  else s = Math.round(x).toLocaleString('ru-RU');
  if (cur === 'UZS') return s;
  return c.after ? `${s} ${c.sym}` : `${c.sym}${s}`;
}
function parseAmount(raw) {
  let s = String(raw ?? '').trim().replace(/[\s\u00a0\u202f]/g, '').replace(/[^\d.,]/g, '');
  if (!s) return 0;
  if (s.includes(',') && s.includes('.')) s = s.replace(/,/g, '');
  else if (s.includes(',')) s = (s.split(',').length === 2 && /,\d{1,2}$/.test(s)) ? s.replace(',', '.') : s.replace(/,/g, '');
  if ((s.match(/\./g) || []).length > 1 || /^\d{1,3}\.\d{3}$/.test(s)) s = s.replace(/\./g, '');
  const n = Number(s);
  return Number.isFinite(n) ? num(n) : NaN;
}
const fmtInput = v => (v === '' || v == null || !Number(v)) ? '' :
  new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(num(v)).replace(/[\u00a0\u202f]/g, ' ');

function sums(pairs) {
  const m = {};
  for (const [cur, v] of pairs) m[cur] = num((m[cur] || 0) + v);
  return Object.entries(m).filter(([, v]) => v > 0.004);
}
const sumHtml = (list, zero = '0') => list.length
  ? list.map(([c, v]) => `<span class="nw">${esc(money(v, c))}</span>`).join('<br>')
  : esc(zero);

/* ---------- расчёт графика платежей ---------- */
const paysOf = id => S.pays.filter(p => p.debt_id === id);
const paidTotal = d => num(paysOf(d.id).reduce((s, p) => s + num(p.amount), 0));
function remaining(d) { const t = num(d.total_amount); return t > 0 ? Math.max(0, num(t - paidTotal(d))) : null; }
function isClosed(d) { const r = remaining(d); return !!d.archived || (r !== null && r <= 0.004); }

function put(map, d, date, period, expected, paidAmt, left) {
  const n = days(today(), date);
  const paid = left <= 0.004;
  map.set(period, {
    d, date, period, expected: num(expected), paidAmt: num(paidAmt), left: num(left), paid, n,
    status: paid ? 'paid' : n < 0 ? 'overdue' : n <= REMIND ? 'soon' : 'later',
    key: `${d.id}:${period}`,
  });
}

// Для каждого долга — платежи по месяцам (12 мес. назад … 36 вперёд).
// Для кредитов с общей суммой остаток распределяется по месяцам по порядку,
// поэтому последний платёж может быть меньше обычного, а после погашения платежей нет.
function buildSchedule() {
  S.sched = new Map();
  const cur = monthStart(today());
  for (const d of S.debts) {
    const map = new Map();
    S.sched.set(d.id, map);
    const ps = paysOf(d.id);
    const total = num(d.total_amount);
    if (d.kind === 'once') {
      const date = parse(d.due_date);
      if (!date) continue;
      const paidAll = paidTotal(d);
      const left = Math.max(0, num(total - paidAll));
      if (left > 0.004 && d.archived) continue;
      put(map, d, date, ym(date), total, paidAll, left);
      continue;
    }
    if (!d.due_day) continue;
    const st = parse(d.start_date), en = parse(d.end_date);
    let pool = total > 0 ? remaining(d) : Infinity;
    for (let i = -12; i <= 36; i++) {
      const m = addM(cur, i), period = ym(m);
      const date = new Date(m.getFullYear(), m.getMonth(), Math.min(d.due_day, dim(m.getFullYear(), m.getMonth())));
      if ((st && date < st) || (en && date > en)) continue;
      const pp = num(ps.filter(p => p.period === period).reduce((s, p) => s + num(p.amount), 0));
      let expected = num(d.monthly_amount);
      if (pool !== Infinity) expected = Math.min(expected, num(pool + pp));
      const left = Math.max(0, num(expected - pp));
      if (pool !== Infinity) pool = num(pool - left);
      if (expected <= 0.004 && pp <= 0) continue;          // долг уже погашен
      if (left > 0.004 && d.archived) continue;             // в архиве — без новых платежей
      put(map, d, date, period, Math.max(expected, pp), pp, left);
    }
  }
}
const occ = (d, m) => S.sched.get(d.id)?.get(ym(m)) || null;
const allOcc = () => [...S.sched.values()].flatMap(m => [...m.values()]);
const reminders = () => allOcc().filter(o => !o.paid && o.n <= REMIND).sort((a, b) => a.date - b.date);
const nextOcc = d => [...(S.sched.get(d.id)?.values() || [])].find(o => !o.paid) || null;
const lastOcc = d => [...(S.sched.get(d.id)?.values() || [])].filter(o => !o.paid).pop() || null;
const byKey = k => allOcc().find(o => o.key === k);

/* ---------- экраны ---------- */
function show(view) {
  for (const id of ['boot', 'setup', 'auth', 'app']) $('#' + id).hidden = id !== view;
}
function setErr(form, msg, field) {
  const e = $('.err', form);
  e.textContent = msg || '';
  $$('[aria-invalid]', form).forEach(x => x.removeAttribute('aria-invalid'));
  if (field) { const f = form.elements[field]; if (f) { f.setAttribute('aria-invalid', 'true'); f.focus(); } }
  return false;
}
function busy(btn, on, label) {
  if (!btn) return;
  if (on) { btn.dataset.label = btn.textContent; btn.textContent = label || 'Сохраняю…'; btn.disabled = true; }
  else { btn.textContent = btn.dataset.label || btn.textContent; btn.disabled = false; }
}
function errText(e) {
  const m = String(e?.message || e || '');
  if (/Invalid login credentials/i.test(m)) return 'Неверный email или пароль.';
  if (/Email not confirmed/i.test(m)) return 'Email ещё не подтверждён — откройте письмо от Supabase и нажмите ссылку.';
  if (/already registered|already been registered/i.test(m)) return 'Такой email уже зарегистрирован — просто войдите.';
  if (/Password should be at least/i.test(m)) return 'Пароль должен быть не короче 6 символов.';
  if (/rate limit|too many/i.test(m)) return 'Слишком много попыток. Подождите минуту и попробуйте снова.';
  if (/Failed to fetch|NetworkError|Load failed|network/i.test(m)) return 'Нет связи с базой. Проверьте интернет и адрес проекта Supabase.';
  if (e?.code === 'PGRST205' || e?.code === '42P01' || /does not exist|Could not find the table/i.test(m))
    return 'В базе нет таблиц. Откройте Supabase → SQL Editor и выполните файл supabase/schema.sql.';
  if (/Invalid API key|No API key|JWT/i.test(m)) return 'Неверный ключ Supabase. Проверьте Project Settings → API.';
  if (/row-level security/i.test(m)) return 'Нет доступа к записи. Выйдите и войдите снова.';
  return m || 'Что-то пошло не так.';
}

let toastTimer;
function toast(msg, action) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>` + (action ? `<button class="btn link" type="button">${esc(action.label)}</button>` : '');
  if (action) $('button', t).onclick = () => { t.classList.remove('on'); action.fn(); };
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), action ? 7000 : 3500);
}
function ask(text, ok = 'Удалить') {
  return new Promise(res => {
    const dl = $('#askDlg');
    $('#askText').textContent = text;
    $('#askOk').textContent = ok;
    dl.returnValue = '';
    dl.addEventListener('close', () => res(dl.returnValue === 'ok'), { once: true });
    dl.showModal();
  });
}

/* ---------- отрисовка ---------- */
function refresh() {
  buildSchedule();
  const rows = S.debts.map(d => occ(d, S.month)).filter(Boolean)
    .sort((a, b) => a.date - b.date || a.d.title.localeCompare(b.d.title, 'ru'));
  renderHeader(rows);
  renderRoute(rows);
  renderAlerts();
  renderPlan(rows);
  renderDebts();
}

function renderHeader(rows) {
  const y = S.month.getFullYear(), m = S.month.getMonth();
  const isCur = ym(S.month) === ym(today());
  $('#monthTitle').textContent = `${MON[m]} ${y}`;
  $('#thisMonth').hidden = isCur;
  $('#planTitle').textContent = `Платежи на ${MON[m].toLowerCase()}`;
  $('#who').textContent = S.user?.email || '';

  const toPay = sums(rows.filter(o => !o.paid).map(o => [o.d.currency, o.left]));
  const period = ym(S.month);
  const debtCur = Object.fromEntries(S.debts.map(d => [d.id, d.currency]));
  const paidM = sums(S.pays.filter(p => p.period === period && debtCur[p.debt_id]).map(p => [debtCur[p.debt_id], num(p.amount)]));
  const owed = sums(S.debts.filter(d => !isClosed(d) && remaining(d) !== null).map(d => [d.currency, remaining(d)]));
  const next = reminders()[0] || allOcc().filter(o => !o.paid && o.n >= 0).sort((a, b) => a.date - b.date)[0];

  $('#figures').innerHTML = `
    <div class="fig"><p class="l">Осталось заплатить в ${esc(monthLoc(m))}</p>
      <div class="n">${sumHtml(toPay, S.debts.length ? 'всё оплачено' : '—')}</div>
      ${next ? `<p class="x">Ближайший: <b>${esc(next.d.title)}</b>, ${esc(fdate(next.date))} — ${esc(rel(next.n))}</p>` : ''}</div>
    <div class="fig"><p class="l">Оплачено за месяц</p><div class="n sub">${sumHtml(paidM)}</div></div>
    <div class="fig"><p class="l">Общий остаток долгов</p><div class="n sub">${sumHtml(owed, '—')}</div></div>`;
}
function monthLoc(m) {
  return ['январе', 'феврале', 'марте', 'апреле', 'мае', 'июне', 'июле', 'августе', 'сентябре', 'октябре', 'ноябре', 'декабре'][m];
}

function renderRoute(rows) {
  const y = S.month.getFullYear(), m = S.month.getMonth(), N = dim(y, m);
  const pos = day => ((day - 1) / (N - 1)) * 100;
  const t = today(), first = new Date(y, m, 1), last = new Date(y, m, N);
  let h = '<div class="track"><i class="line"></i>';
  if (t > last) h += '<i class="past" style="width:calc(100% + 16px)"></i>';
  else if (t >= first) h += `<i class="past" style="width:calc(${pos(t.getDate())}% + 8px)"></i>`;
  const zs = new Date(Math.max(t, first)), ze = new Date(Math.min(new Date(t.getFullYear(), t.getMonth(), t.getDate() + REMIND), last));
  if (zs <= ze) {
    const a = pos(zs.getDate()), b = pos(ze.getDate());
    h += `<i class="zone" style="left:calc(${a}% - 13px);width:calc(${b - a}% + 26px)"></i>`;
  }
  if (t >= first && t <= last) h += `<i class="today" style="left:${pos(t.getDate())}%"><b>сегодня</b></i>`;
  const perDay = {};
  rows.forEach((o, i) => {
    const day = o.date.getDate(), k = perDay[day] = (perDay[day] ?? -1) + 1, p = pos(day);
    const edge = p < 6 ? ' el' : p > 94 ? ' er' : '';
    const label = `${o.d.title}: ${money(o.paid ? o.expected : o.left, o.d.currency)}, ${fdate(o.date)}, ${o.paid ? 'оплачено' : rel(o.n)}`;
    h += `<button type="button" class="stop st-${o.status} ${i % 2 ? 'dn' : 'up'}${edge}" style="left:${p}%;--k:${k}" data-go="${esc(o.key)}" title="${esc(label)}" aria-label="${esc(label)}"><span>${esc(short(o.paid ? o.expected : o.left, o.d.currency))}</span></button>`;
  });
  h += '</div><div class="ticks">' + [...new Set([1, 5, 10, 15, 20, 25, N])].map(d => `<span style="left:${pos(d)}%">${d}</span>`).join('') + '</div>';
  $('#route').innerHTML = h;
}

const statusText = o => o.paid ? 'оплачено' : rel(o.n);

function renderAlerts() {
  const list = reminders();
  const box = $('#alerts');
  box.hidden = !list.length;
  if (!list.length) { box.innerHTML = ''; return; }
  const od = list.filter(o => o.n < 0).length, soon = list.length - od;
  const head = [soon && `${soon} ${plural(soon, ['платёж', 'платежа', 'платежей'])} в ближайшие ${REMIND} дней`, od && `${od} ${plural(od, ['просроченный', 'просроченных', 'просроченных'])}`].filter(Boolean).join(', ');
  const canAsk = 'Notification' in window && Notification.permission === 'default';
  box.innerHTML = `<div class="wrap"><h2>Напоминание: ${esc(head)}</h2><ul>` + list.map(o => `
    <li class="${o.n < 0 ? 'od' : ''}">
      <span class="when-chip">${esc(cap(rel(o.n)))}</span>
      <span class="t"><b>${esc(o.d.title)}</b>${o.d.purpose ? ` — ${esc(o.d.purpose)}` : ''} · ${esc(fdate(o.date, true))} · <b class="nw">${esc(money(o.left, o.d.currency))}</b></span>
      <button class="btn sm pay" type="button" data-pay="${esc(o.key)}">Оплатил</button>
    </li>`).join('') + '</ul>' +
    (canAsk ? '<p class="notif-ask">Хотите получать такие напоминания уведомлением? <button class="btn link" type="button" data-act="notif">Включить уведомления</button></p>' : '') +
    '</div>';
}

function renderPlan(rows) {
  const el = $('#plan');
  if (!S.debts.length) {
    el.innerHTML = `<div class="empty"><h3>Пока нет ни одного долга</h3><p>Добавьте долг: кому, сколько, для чего и какого числа платить. Сайт сам составит план на каждый месяц и напомнит за ${REMIND} дней.</p><button class="btn primary" type="button" data-act="add">+ Добавить первый долг</button></div>`;
    return;
  }
  if (!rows.length) {
    el.innerHTML = `<div class="empty"><h3>В этом месяце платежей нет</h3><p>Переключите месяц стрелками вверху или добавьте новый долг.</p></div>`;
    return;
  }
  const due = sums(rows.map(o => [o.d.currency, o.expected]));
  const left = sums(rows.filter(o => !o.paid).map(o => [o.d.currency, o.left]));
  const fmt = l => l.length ? l.map(([c, v]) => `<b class="nw">${esc(money(v, c))}</b>`).join(' + ') : '<b>0</b>';
  el.innerHTML = '<ul>' + rows.map(o => {
    const show = o.paid ? o.expected : o.left;
    const part = !o.paid && o.paidAmt > 0.004;
    return `<li class="prow st-${o.status}" data-row="${esc(o.key)}">
      <div class="when"><b>${o.date.getDate()}</b><span>${esc(MON_GEN[o.date.getMonth()].slice(0, 3))}, ${WD[o.date.getDay()]}</span></div>
      <div class="what"><h3>${esc(o.d.title)}</h3>${o.d.purpose ? `<p>${esc(o.d.purpose)}</p>` : ''}${o.paid ? '' : `<span class="chip">${esc(statusText(o))}</span>`}</div>
      <div class="amt">${esc(money(show, o.d.currency))}${part ? `<small>осталось из ${esc(money(o.expected, o.d.currency))}</small>` : ''}</div>
      <div class="act">${o.paid ? '<span class="done">✓ оплачено</span>' : `<button class="btn sm pay" type="button" data-pay="${esc(o.key)}">Оплатил</button>`}</div>
    </li>`;
  }).join('') + '</ul>' +
  `<p class="totals"><span>Всего за месяц: ${fmt(due)}</span><span>Осталось: ${fmt(left)}</span></p>`;
}

function kindText(d) {
  if (d.kind === 'once') { const dd = parse(d.due_date); return dd ? `один раз, до ${fdate(dd, true)}` : 'один раз'; }
  let s = `каждый месяц, ${d.due_day}-го`;
  const en = parse(d.end_date);
  if (en) s += `, до ${MON[en.getMonth()].toLowerCase()} ${en.getFullYear()}`;
  return s;
}

function renderDebts() {
  const active = S.debts.filter(d => !isClosed(d)), closed = S.debts.filter(isClosed);
  $$('#tabs button').forEach(b => {
    const n = b.dataset.tab === 'active' ? active.length : closed.length;
    b.textContent = `${b.dataset.tab === 'active' ? 'Активные' : 'Закрытые'} ${n}`;
    b.setAttribute('aria-selected', String(b.dataset.tab === S.tab));
  });
  let list = S.tab === 'active' ? active : closed;
  list = list.slice().sort((a, b) => (nextOcc(a)?.date ?? Infinity) - (nextOcc(b)?.date ?? Infinity) || a.title.localeCompare(b.title, 'ru'));
  const el = $('#debtList');
  if (!list.length) {
    el.innerHTML = S.tab === 'active'
      ? (S.debts.length ? '<div class="empty"><h3>Активных долгов нет</h3><p>Все долги закрыты. Отличная работа!</p></div>' : '<div class="empty"><p>Здесь появятся ваши долги.</p></div>')
      : '<div class="empty"><p>Здесь будут погашенные и убранные в архив долги.</p></div>';
    return;
  }
  el.innerHTML = list.map(d => {
    const rem = remaining(d), paid = paidTotal(d), total = num(d.total_amount);
    const nx = nextOcc(d), lo = lastOcc(d);
    const pct = total > 0 ? Math.min(100, Math.round(paid / total * 100)) : 0;
    const hist = paysOf(d.id).slice().sort((a, b) => (b.paid_on || '').localeCompare(a.paid_on || '') || (b.created_at || '').localeCompare(a.created_at || ''));
    const nums = [];
    if (total > 0) nums.push([`Выплачено ${pct}%`, money(paid, d.currency)], ['Осталось', money(rem, d.currency)]);
    else nums.push(['Всего оплачено', money(paid, d.currency)]);
    if (d.kind === 'monthly') nums.push(['В месяц', money(d.monthly_amount, d.currency)]);
    else if (total <= 0) nums.push(['Сумма', money(total, d.currency)]);
    let payoff = '';
    if (d.kind === 'monthly' && total > 0 && rem > 0 && lo && lo.date >= today()) payoff = ` Закроется примерно в ${monthLoc(lo.date.getMonth())} ${lo.date.getFullYear()}.`;
    const isOpen = S.open.has(d.id);
    return `<article class="debt" data-debt="${esc(d.id)}">
      <div class="debt-head"><h3>${esc(d.title)}</h3><span class="kind">${esc(kindText(d))}</span></div>
      ${d.purpose ? `<p class="purpose"><i>Для чего:</i> ${esc(d.purpose)}</p>` : ''}
      ${total > 0 ? `<div class="bar" role="img" aria-label="Выплачено ${pct}%"><i style="width:${pct}%"></i></div>` : ''}
      <dl class="nums">${nums.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
      ${nx && !d.archived ? `<p class="next st-${nx.status}">Следующий платёж: <b>${esc(fdate(nx.date, true))} — ${esc(money(nx.left, d.currency))}</b>, ${esc(rel(nx.n))}.${esc(payoff)}</p>`
        : `<p class="next">${d.archived ? 'В архиве.' : 'Долг погашен полностью.'}</p>`}
      ${d.note ? `<p class="note">${esc(d.note)}</p>` : ''}
      <div class="acts">
        ${nx && !d.archived ? `<button class="btn sm pay" type="button" data-pay="${esc(nx.key)}">Оплатил</button>` : ''}
        <button class="btn sm ghost" type="button" data-act="hist" aria-expanded="${isOpen}">История${hist.length ? ' · ' + hist.length : ''}</button>
        <button class="btn sm ghost" type="button" data-act="edit">Изменить</button>
        <button class="btn sm link" type="button" data-act="del">Удалить</button>
      </div>
      ${isOpen ? `<div class="hist">${hist.length ? '<ul>' + hist.map(p => `<li>
          <span>${esc(fdate(parse(p.paid_on), true))} <small>· за ${esc(monthName(p.period))}</small></span>
          <span class="a">${esc(money(p.amount, d.currency))}</span>
          <button class="x" type="button" data-delpay="${esc(p.id)}" aria-label="Удалить эту оплату" title="Удалить эту оплату">×</button>
        </li>`).join('') + '</ul>' : '<p class="none">Оплат пока нет.</p>'}
        <button class="btn sm link" type="button" data-act="addpay">+ Добавить оплату вручную</button></div>` : ''}
    </article>`;
  }).join('');
}

/* ---------- загрузка данных ---------- */
async function load(quiet) {
  if (S.loading) return;
  S.loading = true;
  try {
    const [d, p, pr] = await Promise.all([
      S.sb.from('debts').select('*').order('created_at', { ascending: true }),
      S.sb.from('payments').select('*').order('paid_on', { ascending: false }),
      S.sb.from('profiles').select('*').maybeSingle(),
    ]);
    for (const r of [d, p, pr]) if (r.error) throw r.error;
    S.debts = d.data || [];
    S.pays = p.data || [];
    S.profile = pr.data || null;
    S.loaded = true;
    S.loadedAt = Date.now();
    refresh();
    checkNotify();
    saveSnapshot();
  } catch (e) {
    if (!quiet || !S.loaded) {
      $('#plan').innerHTML = `<div class="load-err"><p>${esc(errText(e))}</p><button class="btn" type="button" data-act="reload">Повторить</button></div>`;
      $('#debtList').innerHTML = '';
    }
    console.error(e);
  } finally {
    S.loading = false;
  }
}

/* ---------- долг: форма ---------- */
function toggleKind(form) {
  const kind = form.elements.kind.value;
  $$('[data-when]', form).forEach(el => { el.hidden = el.dataset.when !== kind; });
}
function openDebt(d) {
  S.editing = d || null;
  const f = $('#debtForm');
  f.reset();
  setErr(f, '');
  $('#debtDlgTitle').textContent = d ? 'Изменить долг' : 'Новый долг';
  $$('[data-new]', f).forEach(el => { el.hidden = !!d; });
  $$('[data-edit]', f).forEach(el => { el.hidden = !d; });
  const e = f.elements;
  if (d) {
    e.title.value = d.title || '';
    e.purpose.value = d.purpose || '';
    e.kind.value = d.kind;
    e.currency.value = d.currency;
    e.total_amount.value = fmtInput(d.total_amount);
    e.monthly_amount.value = fmtInput(d.monthly_amount);
    e.due_day.value = d.due_day || '';
    e.start_date.value = d.start_date || '';
    e.end_date.value = d.end_date || '';
    e.due_date.value = d.due_date || '';
    e.note.value = d.note || '';
    e.archived.checked = !!d.archived;
  } else {
    e.start_date.value = ymd(today());
    let last = null;
    try { last = localStorage.getItem('dolgi.currency'); } catch {}
    if (last && CUR[last]) e.currency.value = last;
  }
  toggleKind(f);
  $('#debtDlg').showModal();
  e.title.focus();
}

async function saveDebt(ev) {
  ev.preventDefault();
  const f = ev.target, e = f.elements, btn = $('[type=submit]', f);
  const kind = e.kind.value;
  const title = e.title.value.trim();
  if (!title) return setErr(f, 'Напишите, кому должны или как назвать долг.', 'title');
  const total = parseAmount(e.total_amount.value);
  if (Number.isNaN(total)) return setErr(f, 'Сумма долга — только цифры, например 12 000 000.', 'total_amount');
  const row = {
    title, kind,
    purpose: e.purpose.value.trim() || null,
    currency: e.currency.value,
    total_amount: total,
    note: e.note.value.trim() || null,
  };
  if (kind === 'monthly') {
    const monthly = parseAmount(e.monthly_amount.value);
    if (!(monthly > 0)) return setErr(f, 'Укажите, сколько платить в месяц.', 'monthly_amount');
    const day = parseInt(e.due_day.value, 10);
    if (!(day >= 1 && day <= 31)) return setErr(f, 'Укажите число месяца от 1 до 31.', 'due_day');
    const start = e.start_date.value || ymd(today());
    const end = e.end_date.value || null;
    if (end && end < start) return setErr(f, 'Последний платёж не может быть раньше первого.', 'end_date');
    Object.assign(row, { monthly_amount: monthly, due_day: day, start_date: start, end_date: end, due_date: null });
  } else {
    if (!(total > 0)) return setErr(f, 'Укажите сумму долга.', 'total_amount');
    if (!e.due_date.value) return setErr(f, 'Укажите, до какого числа вернуть.', 'due_date');
    Object.assign(row, { due_date: e.due_date.value, monthly_amount: 0, due_day: null, end_date: null });
    if (!S.editing) row.start_date = ymd(today());
  }
  let before = 0;
  if (!S.editing) {
    before = parseAmount(e.paid_before.value);
    if (Number.isNaN(before)) return setErr(f, '«Уже выплачено» — только цифры.', 'paid_before');
    if (before > 0 && total > 0 && before > total) return setErr(f, 'Выплачено больше, чем вся сумма долга.', 'paid_before');
  } else {
    row.archived = e.archived.checked;
  }
  setErr(f, '');
  busy(btn, true);
  try {
    if (S.editing) {
      const { data, error } = await S.sb.from('debts').update(row).eq('id', S.editing.id).select().single();
      if (error) throw error;
      S.debts = S.debts.map(x => x.id === data.id ? data : x);
      toast('Изменения сохранены');
    } else {
      const { data, error } = await S.sb.from('debts').insert(row).select().single();
      if (error) throw error;
      S.debts.push(data);
      if (before > 0) {
        const r = await S.sb.from('payments').insert({ debt_id: data.id, amount: before, period: 'initial', paid_on: data.start_date || ymd(today()) }).select().single();
        if (r.error) throw r.error;
        S.pays.unshift(r.data);
      }
      try { localStorage.setItem('dolgi.currency', row.currency); } catch {}
      toast('Долг добавлен');
    }
    $('#debtDlg').close();
    refresh();
    saveSnapshot();
  } catch (err) {
    setErr(f, errText(err));
  } finally {
    busy(btn, false);
  }
}

async function deleteDebt(d) {
  if (!(await ask(`Удалить «${d.title}» вместе со всей историей оплат? Это нельзя отменить.`))) return;
  const { error } = await S.sb.from('debts').delete().eq('id', d.id);
  if (error) return toast(errText(error));
  S.debts = S.debts.filter(x => x.id !== d.id);
  S.pays = S.pays.filter(p => p.debt_id !== d.id);
  refresh();
  saveSnapshot();
  toast('Долг удалён');
}

/* ---------- оплата ---------- */
function openPay(o) {
  S.payFor = o;
  const f = $('#payForm'), e = f.elements, d = o.d;
  f.reset();
  setErr(f, '');
  $('#payWhat').textContent = `${d.title}${d.purpose ? ' — ' + d.purpose : ''}${o.date ? ' · срок ' + fdate(o.date, true) : ''}`;
  e.amount.value = fmtInput(o.left > 0 ? o.left : (d.kind === 'monthly' ? d.monthly_amount : remaining(d)));
  e.paid_on.value = ymd(today());
  const sel = e.period;
  sel.innerHTML = '';
  const base = monthStart(today()), opts = new Set();
  for (let i = -12; i <= 12; i++) opts.add(ym(addM(base, i)));
  if (o.period) opts.add(o.period);
  [...opts].filter(p => p !== 'initial').sort().forEach(p => sel.add(new Option(cap(monthName(p)), p)));
  if (num(d.total_amount) > 0) sel.add(new Option('Выплачено раньше (без месяца)', 'initial'));
  sel.value = o.period || ym(today());
  $('#payPeriodWrap').hidden = d.kind !== 'monthly';
  $('#payDlg').showModal();
  e.amount.focus();
  e.amount.select();
}

async function savePay(ev) {
  ev.preventDefault();
  const f = ev.target, e = f.elements, btn = $('[type=submit]', f), o = S.payFor;
  const amount = parseAmount(e.amount.value);
  if (!(amount > 0)) return setErr(f, 'Укажите сумму оплаты.', 'amount');
  if (!e.paid_on.value) return setErr(f, 'Укажите дату оплаты.', 'paid_on');
  const period = o.d.kind === 'monthly' ? e.period.value : (o.period || ym(parse(o.d.due_date) || today()));
  busy(btn, true);
  try {
    const { data, error } = await S.sb.from('payments').insert({ debt_id: o.d.id, amount, paid_on: e.paid_on.value, period }).select().single();
    if (error) throw error;
    S.pays.unshift(data);
    $('#payDlg').close();
    refresh();
    saveSnapshot();
    const closedNow = remaining(o.d) !== null && remaining(o.d) <= 0.004;
    toast(closedNow ? `Долг «${o.d.title}» погашен полностью!` : `Оплата ${money(amount, o.d.currency)} записана`, { label: 'Отменить', fn: () => deletePay(data.id, true) });
  } catch (err) {
    setErr(f, errText(err));
  } finally {
    busy(btn, false);
  }
}

async function deletePay(id, silent) {
  const p = S.pays.find(x => x.id === id);
  if (!p) return;
  if (!silent) {
    const d = S.debts.find(x => x.id === p.debt_id);
    if (!(await ask(`Удалить оплату ${money(p.amount, d?.currency || 'UZS')} от ${fdate(parse(p.paid_on), true)}?`))) return;
  }
  const { error } = await S.sb.from('payments').delete().eq('id', id);
  if (error) return toast(errText(error));
  S.pays = S.pays.filter(x => x.id !== id);
  refresh();
  saveSnapshot();
  toast(silent ? 'Оплата отменена' : 'Оплата удалена');
}

/* ---------- уведомления ---------- */
const store = {
  async get(name) {
    try {
      if ('caches' in window) {
        const r = await (await caches.open('dolgi-v1')).match(new URL('__dolgi/' + name, document.baseURI));
        return r ? await r.json() : null;
      }
    } catch {}
    try { return JSON.parse(localStorage.getItem('dolgi.' + name) || 'null'); } catch { return null; }
  },
  async set(name, val) {
    try {
      if ('caches' in window) {
        await (await caches.open('dolgi-v1')).put(new URL('__dolgi/' + name, document.baseURI),
          new Response(JSON.stringify(val), { headers: { 'content-type': 'application/json' } }));
        return;
      }
    } catch {}
    try { localStorage.setItem('dolgi.' + name, JSON.stringify(val)); } catch {}
  },
};

async function notify(title, body, tag) {
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
    if (reg) return await reg.showNotification(title, { body, tag, icon: 'icon-192.png', badge: 'icon-192.png' });
  } catch {}
  try { new Notification(title, { body, tag, icon: 'icon-192.png' }); } catch {}
}

async function checkNotify() {
  if (!S.loaded || !('Notification' in window) || Notification.permission !== 'granted') return;
  const done = (await store.get('notified')) || {};
  let changed = false;
  for (const o of reminders()) {
    const stage = o.n < 0 ? 'overdue' : o.n === 0 ? 'today' : 'soon';
    const k = `${o.key}:${stage}`;
    if (done[k]) continue;
    done[k] = Date.now();
    changed = true;
    const title = stage === 'overdue' ? 'Просрочен платёж' : stage === 'today' ? 'Сегодня день платежа' : `Платёж ${rel(o.n)}`;
    await notify(title, `${o.d.title} — ${money(o.left, o.d.currency)}${o.d.purpose ? ' · ' + o.d.purpose : ''} (${fdate(o.date, true)})`, k);
  }
  if (changed) {
    const cutoff = Date.now() - 90 * 864e5;
    for (const k of Object.keys(done)) if (done[k] < cutoff) delete done[k];
    await store.set('notified', done);
  }
}

// Снимок ближайших платежей для фоновой проверки (service worker).
function saveSnapshot() {
  const list = allOcc().filter(o => !o.paid && o.n >= 0 && o.n <= 45).map(o => ({
    key: o.key, date: ymd(o.date),
    body: `${o.d.title} — ${money(o.left, o.d.currency)}${o.d.purpose ? ' · ' + o.d.purpose : ''} (${fdate(o.date, true)})`,
  }));
  store.set('reminders', list);
}

async function setupBackground() {
  try {
    if (!('serviceWorker' in navigator)) return;
    const reg = await navigator.serviceWorker.ready;
    if (!('periodicSync' in reg)) return;
    const st = await navigator.permissions.query({ name: 'periodic-background-sync' });
    if (st.state === 'granted') await reg.periodicSync.register('dolgi-check', { minInterval: 12 * 3600 * 1000 });
  } catch {}
}

async function enableNotifications() {
  if (!('Notification' in window)) {
    toast('Этот браузер не поддерживает уведомления. На iPhone добавьте сайт на экран Домой.');
    return;
  }
  const p = await Notification.requestPermission();
  renderNotifState();
  renderAlerts();
  if (p === 'granted') {
    await notify('Уведомления включены', `Напомню за ${REMIND} дней до каждого платежа.`, 'dolgi-on');
    checkNotify();
    setupBackground();
  } else if (p === 'denied') {
    toast('Уведомления запрещены. Разрешите их в настройках сайта в браузере.');
  }
}
function renderNotifState() {
  const st = !('Notification' in window) ? 'unsupported' : Notification.permission;
  $('#notifState').textContent = {
    granted: 'Включены на этом устройстве.',
    denied: 'Запрещены. Разрешите их в настройках сайта в браузере (значок замка в адресной строке).',
    default: 'Пока выключены.',
    unsupported: 'Этот браузер не умеет показывать уведомления.',
  }[st];
  $('#notifBtn').hidden = st !== 'default';
}

/* ---------- календарь .ics ---------- */
function icsEscape(s) { return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n'); }
function icsFold(line) {
  const out = [];
  let cur = '', bytes = 0;
  for (const ch of line) {
    const b = new TextEncoder().encode(ch).length;
    if (bytes + b > 73) { out.push(cur); cur = ' '; bytes = 1; }
    cur += ch; bytes += b;
  }
  out.push(cur);
  return out.join('\r\n');
}
function buildIcs() {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Dolgi//Debts//RU', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Платежи по долгам'];
  const limit = addM(monthStart(today()), 12);
  let count = 0;
  for (const o of allOcc()) {
    if (o.paid || o.n < 0 || o.date >= limit) continue;
    const d = o.d, start = ymd(o.date).replace(/-/g, '');
    const nextDay = new Date(o.date); nextDay.setDate(nextDay.getDate() + 1);
    const desc = [d.purpose && `Для чего: ${d.purpose}`, d.note].filter(Boolean).join('\n');
    L.push('BEGIN:VEVENT', `UID:${o.key.replace(':', '-')}@dolgi`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${start}`, `DTEND;VALUE=DATE:${ymd(nextDay).replace(/-/g, '')}`,
      `SUMMARY:${icsEscape(`Платёж: ${d.title} — ${money(o.left, d.currency)}`)}`,
      ...(desc ? [`DESCRIPTION:${icsEscape(desc)}`] : []),
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-P4DT15H', `DESCRIPTION:${icsEscape(`Через ${REMIND} дней платёж: ${d.title}`)}`, 'END:VALARM',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:PT9H', `DESCRIPTION:${icsEscape(`Сегодня платёж: ${d.title}`)}`, 'END:VALARM',
      'END:VEVENT');
    count++;
  }
  L.push('END:VCALENDAR');
  return { text: L.map(icsFold).join('\r\n') + '\r\n', count };
}
function downloadIcs() {
  const { text, count } = buildIcs();
  if (!count) return toast('Нет будущих платежей для календаря.');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: 'platezhi-po-dolgam.ics' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast(`Календарь: ${count} ${plural(count, ['платёж', 'платежа', 'платежей'])}. Откройте файл, чтобы добавить.`);
}

/* ---------- настройки ---------- */
function openSettings() {
  renderNotifState();
  $('#tgForm').elements.chat.value = S.profile?.telegram_chat_id || '';
  $('#tgErr').textContent = '';
  let host = '';
  try { host = new URL(S.cfg.url).host; } catch {}
  $('#acctInfo').textContent = `${S.user?.email || ''} · база ${host}`;
  $('#unlinkBtn').hidden = !S.cfg?.local;
  $('#setDlg').showModal();
}
async function saveTelegram(ev) {
  ev.preventDefault();
  const v = ev.target.elements.chat.value.trim(), btn = $('[type=submit]', ev.target);
  if (v && !/^-?\d{3,20}$/.test(v)) { $('#tgErr').textContent = 'Chat ID — это только цифры, например 123456789.'; return; }
  $('#tgErr').textContent = '';
  busy(btn, true);
  try {
    const { data, error } = await S.sb.from('profiles').upsert({ user_id: S.user.id, telegram_chat_id: v || null, updated_at: new Date().toISOString() }).select().single();
    if (error) throw error;
    S.profile = data;
    toast(v ? 'Telegram сохранён' : 'Telegram отключён');
  } catch (err) {
    $('#tgErr').textContent = errText(err);
  } finally {
    busy(btn, false);
  }
}

/* ---------- подключение и вход ---------- */
function getCfg() {
  const c = window.DOLGI_CONFIG || {};
  if (c.SUPABASE_URL && c.SUPABASE_ANON_KEY) return { url: c.SUPABASE_URL.trim(), key: c.SUPABASE_ANON_KEY.trim(), local: false };
  try {
    const s = JSON.parse(localStorage.getItem(CFG_KEY) || 'null');
    if (s?.url && s?.key) return { url: s.url, key: s.key, local: true };
  } catch {}
  return null;
}
function connect(cfg) {
  S.cfg = cfg;
  S.sb = window.supabase.createClient(cfg.url, cfg.key);
  $('#resetCfg').hidden = !cfg.local;
  S.sb.auth.onAuthStateChange((event, session) => { setTimeout(() => onSession(session), 0); });
  S.sb.auth.getSession().then(({ data }) => onSession(data?.session)).catch(() => show('auth'));
}
function onSession(session) {
  const u = session?.user || null;
  if (!u) {
    S.user = null; S.loaded = false; S.debts = []; S.pays = []; S.profile = null;
    show('auth');
    return;
  }
  if (S.user?.id === u.id && (S.loaded || S.loading)) return;
  S.user = u;
  show('app');
  $('#plan').innerHTML = '<p class="muted">Загружаю ваши долги…</p>';
  load();
}
function resetConfig() {
  try { localStorage.removeItem(CFG_KEY); } catch {}
  location.reload();
}

async function submitSetup(ev) {
  ev.preventDefault();
  const f = ev.target, e = f.elements, btn = $('[type=submit]', f);
  let url = e.url.value.trim().replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
  const key = e.key.value.trim();
  if (!/^https:\/\/[^\s/]+$/.test(url)) return setErr(f, 'Адрес должен выглядеть так: https://abcd1234.supabase.co', 'url');
  if (key.length < 20) return setErr(f, 'Вставьте публичный ключ целиком (anon или publishable).', 'key');
  setErr(f, '');
  busy(btn, true, 'Проверяю…');
  try {
    const test = window.supabase.createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    const { error } = await test.from('debts').select('id').limit(1);
    let noTables = false;
    if (error) {
      const m = String(error.message || '');
      if (error.code === 'PGRST205' || error.code === '42P01' || /Could not find the table|does not exist/i.test(m)) noTables = true;
      else if (!/permission denied|row-level security/i.test(m) && error.code !== '42501') throw error;
    }
    try { localStorage.setItem(CFG_KEY, JSON.stringify({ url, key })); } catch {}
    connect({ url, key, local: true });
    if (noTables) toast('База подключена, но таблиц ещё нет: выполните supabase/schema.sql в SQL Editor.');
  } catch (err) {
    setErr(f, errText(err));
  } finally {
    busy(btn, false);
  }
}

async function submitAuth(ev) {
  ev.preventDefault();
  const f = ev.target, e = f.elements, btn = $('#authSubmit');
  const email = e.email.value.trim(), password = e.password.value;
  $('.ok-msg', f).textContent = '';
  if (!/^\S+@\S+\.\S+$/.test(email)) return setErr(f, 'Введите email.', 'email');
  if (password.length < 6) return setErr(f, 'Пароль — не короче 6 символов.', 'password');
  setErr(f, '');
  busy(btn, true, S.signup ? 'Создаю…' : 'Вхожу…');
  try {
    if (S.signup) {
      const { data, error } = await S.sb.auth.signUp({ email, password, options: { emailRedirectTo: location.href.split('#')[0] } });
      if (error) throw error;
      if (!data.session) {
        $('.ok-msg', f).textContent = `Мы отправили письмо на ${email}. Откройте его, нажмите ссылку подтверждения — и войдите здесь.`;
        setMode(false);
      }
    } else {
      const { error } = await S.sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
    }
  } catch (err) {
    setErr(f, errText(err));
  } finally {
    busy(btn, false);
    setMode(S.signup);
  }
}
function setMode(signup) {
  S.signup = signup;
  $('#authTitle').textContent = signup ? 'Регистрация' : 'Вход';
  $('#authSubmit').textContent = signup ? 'Создать аккаунт' : 'Войти';
  $('#authToggle').textContent = signup ? 'Уже есть аккаунт? Войти' : 'Нет аккаунта? Зарегистрироваться';
  $('#authForm').elements.password.autocomplete = signup ? 'new-password' : 'current-password';
}

/* ---------- события ---------- */
function bind() {
  $('#setupForm').addEventListener('submit', submitSetup);
  $('#authForm').addEventListener('submit', submitAuth);
  $('#authToggle').addEventListener('click', () => { setMode(!S.signup); setErr($('#authForm'), ''); $('.ok-msg', $('#authForm')).textContent = ''; });
  $('#resetCfg').addEventListener('click', resetConfig);
  $('#unlinkBtn').addEventListener('click', async () => { if (await ask('Отключить эту базу на этом устройстве? Данные в базе останутся.', 'Отключить')) resetConfig(); });

  $('#addBtn').addEventListener('click', () => openDebt());
  $('#fab').addEventListener('click', () => openDebt());
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#prevMonth').addEventListener('click', () => { S.month = addM(S.month, -1); refresh(); });
  $('#nextMonth').addEventListener('click', () => { S.month = addM(S.month, 1); refresh(); });
  $('#thisMonth').addEventListener('click', () => { S.month = monthStart(today()); refresh(); });
  $('#tabs').addEventListener('click', ev => { const b = ev.target.closest('[data-tab]'); if (b) { S.tab = b.dataset.tab; renderDebts(); } });

  $('#debtForm').addEventListener('submit', saveDebt);
  $('#debtForm').addEventListener('change', ev => { if (ev.target.name === 'kind') toggleKind(ev.currentTarget); });
  $('#payForm').addEventListener('submit', savePay);
  $('#tgForm').addEventListener('submit', saveTelegram);
  $('#notifBtn').addEventListener('click', enableNotifications);
  $('#icsBtn').addEventListener('click', downloadIcs);
  $('#logoutBtn').addEventListener('click', async () => { $('#setDlg').close(); await S.sb.auth.signOut(); });
  $$('dialog').forEach(dl => dl.addEventListener('click', ev => {
    if (ev.target.closest('[data-close]')) dl.close();
    else if (ev.target === dl) dl.close();   // клик по затемнению
  }));
  document.addEventListener('focusout', ev => {
    if (ev.target.classList?.contains('money')) { const v = parseAmount(ev.target.value); if (v > 0) ev.target.value = fmtInput(v); }
  });

  document.addEventListener('click', ev => {
    const t = ev.target.closest('[data-pay],[data-go],[data-act],[data-delpay]');
    if (!t) return;
    const card = t.closest('[data-debt]');
    const d = card && S.debts.find(x => x.id === card.dataset.debt);
    if (t.dataset.pay) { const o = byKey(t.dataset.pay); if (o) openPay(o); return; }
    if (t.dataset.delpay) { deletePay(t.dataset.delpay); return; }
    if (t.dataset.go) {
      const row = $$('[data-row]').find(r => r.dataset.row === t.dataset.go);
      if (row) { row.scrollIntoView({ behavior: 'smooth', block: 'center' }); row.classList.add('flash'); setTimeout(() => row.classList.remove('flash'), 1600); }
      return;
    }
    switch (t.dataset.act) {
      case 'add': openDebt(); break;
      case 'reload': load(); break;
      case 'notif': enableNotifications(); break;
      case 'edit': if (d) openDebt(d); break;
      case 'del': if (d) deleteDebt(d); break;
      case 'hist': if (d) { S.open.has(d.id) ? S.open.delete(d.id) : S.open.add(d.id); renderDebts(); } break;
      case 'addpay': if (d) {
        const o = nextOcc(d) || { d, period: d.kind === 'monthly' ? ym(today()) : ym(parse(d.due_date) || today()), left: 0, date: null };
        openPay({ ...o, left: 0 });
      } break;
    }
  });

  // Обновляем при возвращении на вкладку и раз в полчаса (сменилась дата, оплатили с телефона и т. п.)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && S.loaded && Date.now() - S.loadedAt > 60 * 1000) load(true);
  });
  setInterval(() => { if (S.loaded) { refresh(); checkNotify(); } }, 30 * 60 * 1000);
}

/* ---------- старт ---------- */
function start() {
  S.month = monthStart(today());
  bind();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').then(() => setupBackground()).catch(() => {});
  }
  if (!window.supabase?.createClient) {
    show('setup');
    setErr($('#setupForm'), 'Не загрузилась библиотека Supabase. Проверьте интернет и обновите страницу.');
    return;
  }
  const cfg = getCfg();
  if (!cfg) { show('setup'); $('#setupForm').elements.url.focus(); return; }
  connect(cfg);
}

start();
}
