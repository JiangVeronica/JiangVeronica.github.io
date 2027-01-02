/* 书籍收纳本 · iPad 只读伴读：离线缓存 Service Worker
 * - 联网时走网络并顺手更新缓存；断网时从缓存读页面壳、公共数据和缓存过的书；
 * - 缓存名必须与 app.js 里的 OFFLINE_CACHE 一致（bm-book-reader-v1）。
 */
const CACHE = 'bm-book-reader-v1';
const SHELL = ['./', './index.html', './style.css', './app.js', './config.js'];

function normKey(input) {
  const u = new URL(input, self.registration.scope);
  u.search = '';
  u.hash = '';
  return u.href;
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(SHELL.map(async (u) => {
      try { await cache.add(new Request(normKey(u), { cache: 'reload' })); } catch (e) {}
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((k) => k.indexOf('bm-book-reader-') === 0 && k !== CACHE)
      .map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

async function handleFetch(request) {
  const key = normKey(request.url);
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(request);
    if (res && res.ok && res.status === 200) {
      cache.put(key, res.clone()).catch(() => {});
    }
    return res;
  } catch (err) {
    let hit = await cache.match(key);
    if (!hit && request.mode === 'navigate') {
      hit = await cache.match(normKey('./index.html')) || await cache.match(normKey('./'));
    }
    if (hit) return hit;
    return new Response('离线，且本机还没有缓存这个文件。', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin !== self.location.origin) return;
  const scopePath = new URL(self.registration.scope).pathname;
  if (u.pathname.indexOf(scopePath) !== 0) return;
  event.respondWith(handleFetch(req));
});
