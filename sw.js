/* Service worker: открывает сайт по клику на уведомление и (на Android,
   если сайт установлен как приложение) раз в ~12 часов проверяет
   снимок ближайших платежей, чтобы напомнить, даже когда сайт закрыт. */
const CACHE = 'dolgi-v1';
const REMIND = 5;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) if ('focus' in c) return c.focus();
    return self.clients.openWindow(self.registration.scope);
  })());
});

self.addEventListener('periodicsync', e => {
  if (e.tag === 'dolgi-check') e.waitUntil(check());
});

async function check() {
  const cache = await caches.open(CACHE);
  const url = name => new URL('__dolgi/' + name, self.registration.scope).href;
  const read = async name => { const r = await cache.match(url(name)); return r ? r.json() : null; };
  const list = (await read('reminders')) || [];
  const done = (await read('notified')) || {};
  const t = new Date(); t.setHours(0, 0, 0, 0);
  let changed = false;
  for (const it of list) {
    const [y, m, d] = it.date.split('-').map(Number);
    const n = Math.round((new Date(y, m - 1, d) - t) / 864e5);
    if (n < 0 || n > REMIND) continue;
    const stage = n === 0 ? 'today' : 'soon';
    const key = `${it.key}:${stage}`;
    if (done[key]) continue;
    done[key] = Date.now();
    changed = true;
    const title = n === 0 ? 'Сегодня день платежа' : n === 1 ? 'Платёж завтра' : `Платёж через ${n} ${n < 5 ? 'дня' : 'дней'}`;
    await self.registration.showNotification(title, { body: it.body, tag: key, icon: 'icon-192.png', badge: 'icon-192.png' });
  }
  if (changed) {
    await cache.put(url('notified'), new Response(JSON.stringify(done), { headers: { 'content-type': 'application/json' } }));
  }
}
