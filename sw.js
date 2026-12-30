/* Service Worker إصدار 6: تحديث إجباري — الشبكة أولًا من غير كاش HTTP، والكاش للشغل من غير نت بس */
const CACHE = "barcode-expiry-v6";
const FILES = ["./", "./index.html", "./style.css?v=6", "./app.js?v=6", "./manifest.webmanifest", "./icon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => Promise.all(FILES.map((f) =>
        fetch(f, { cache: "no-cache" }).then((res) => { if (res && res.ok) return cache.put(f, res); }).catch(() => {})
      )))
      .then(() => self.skipWaiting())
  );
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return; /* Supabase وقواعد الباركود ما يتخزنوش */
  /* قاعدة المنتجات كبيرة: من الكاش الأول، وتتحدث مع كل إصدار جديد */
  if (url.pathname.endsWith("products.json")) {
    event.respondWith(
      caches.match(event.request).then((hit) => hit || fetch(event.request).then((res) => {
        if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(event.request, copy)); }
        return res;
      }))
    );
    return;
  }
  /* باقي الملفات: الشبكة أولًا متجاوزًا كاش المتصفح، عشان أي نسخة جديدة توصل فورًا */
  event.respondWith(
    fetch(event.request, { cache: "no-cache" })
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true }))
  );
});
