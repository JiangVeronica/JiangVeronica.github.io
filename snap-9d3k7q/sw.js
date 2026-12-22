// 拍照手册离线缓存与更新
const VERSION = "2026.12.22-f2da96";
const CACHE = "photo-book-" + VERSION;
const SCOPE = self.registration.scope;
const SHELL = [
  "./", "./index.html", "./manifest.webmanifest", "./favicon.png",
  "./icon-180.png", "./icon-192.png", "./icon-512.png", "./icon-maskable-512.png",
  "./img/card-bigchar.jpg",
  "./img/card-profile.jpg",
  "./img/card-rock.jpg",
  "./img/card-snow.jpg",
  "./img/card-summit.jpg",
  "./img/card-temple.jpg",
  "./img/card-walk.jpg",
  "./img/t-01.jpg",
  "./img/t-02.jpg",
  "./img/t-03.jpg",
  "./img/t-04.jpg",
  "./img/t-05.jpg",
  "./img/t-06.jpg",
  "./img/t-07.jpg",
  "./img/t-08.jpg",
  "./img/t-09.jpg",
  "./img/t-10.jpg",
  "./img/t-11.jpg",
  "./img/t-12.jpg",
  "./img/t-13.jpg",
  "./img/t-14.jpg",
  "./img/t-15.jpg",
  "./img/t-16.jpg",
  "./img/t-17.jpg",
  "./img/t-18.jpg",
  "./img/t-19.jpg",
  "./img/t-20.jpg",
  "./img/t-21.jpg",
  "./img/t-22.jpg",
  "./img/t-23.jpg",
  "./img/t-24.jpg",
  "./img/t-25.jpg",
  "./img/t-26.jpg",
  "./img/t-27.jpg",
  "./img/t-28.jpg",
  "./img/t-29.jpg",
  "./img/t-30.jpg",
  "./img/t-31.jpg",
  "./img/t-32.jpg",
  "./img/t-33.jpg",
  "./img/t-34.jpg",
  "./img/t-35.jpg",
  "./img/t-36.jpg",
  "./img/t-37.jpg",
  "./img/t-38.jpg",
  "./img/t-39.jpg",
  "./img/t-40.jpg",
  "./img/t-41.jpg",
  "./img/t-42.jpg",
  "./img/t-43.jpg",
  "./img/t-44.jpg",
  "./img/t-45.jpg",
  "./img/t-51.jpg",
  "./img/t-52.jpg",
  "./img/t-53.jpg",
  "./img/t-54.jpg",
  "./img/t-55.jpg",
  "./img/t-56.jpg",
  "./img/t-57.jpg",
  "./img/t-58.jpg",
  "./img/t-59.jpg",
  "./img/t-60.jpg",
  "./img/t-61.jpg",
  "./img/t-62.jpg",
  "./img/t-63.jpg",
  "./img/t-64.jpg",
  "./img/t-65.jpg",
  "./img/t-66.jpg",
  "./img/t-67.jpg",
  "./img/t-68.jpg",
  "./img/t-69.jpg",
  "./img/t-70.jpg",
  "./img/t-71.jpg",
  "./img/t-72.jpg",
  "./img/t-73.jpg",
  "./img/t-76.jpg",
  "./img/t-77.jpg",
  "./img/t-78.jpg",
  "./img/t-79.jpg",
  "./img/t-80.jpg",
  "./img/t-81.jpg",
  "./img/t-82.jpg",
  "./img/t-83.jpg",
  "./img/t-84.jpg"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(k => k.startsWith("photo-book-") && k !== CACHE).map(k => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});

async function warm(urls){
  const cache = await caches.open(CACHE);
  const queue = urls.slice();
  async function worker(){
    while(queue.length){
      const u = queue.shift();
      try{
        if(await cache.match(u)) continue;
        const res = await fetch(u, {cache:"force-cache"});
        if(res && res.ok) await cache.put(u, res);
      }catch(e){}
    }
  }
  await Promise.all([worker(), worker(), worker()]);
}

self.addEventListener("message", event => {
  const d = event.data || {};
  if(d.type === "WARM" && Array.isArray(d.urls)){
    event.waitUntil(warm(d.urls));
  }
});

self.addEventListener("fetch", event => {
  const req = event.request;
  if(req.method !== "GET") return;
  const url = new URL(req.url);
  if(url.origin !== self.location.origin) return;
  if(req.mode === "navigate"){
    event.respondWith(
      caches.match(new URL("./index.html", SCOPE).href).then(hit => hit || fetch(req))
    );
    return;
  }
  event.respondWith(
    caches.match(req).then(hit => {
      if(hit) return hit;
      return fetch(req).then(res => {
        if(res && res.ok && (req.destination === "image" || /\.(jpe?g|png|webp|svg)$/i.test(url.pathname))){
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put(req, copy));
        }
        return res;
      }).catch(() => caches.match(new URL("./index.html", SCOPE).href));
    })
  );
});
