/* Pittara Khushiyan Ka — Lightweight Offline Service Worker */
"use strict";

var SHELL_CACHE = "pkk-shell-v1";
var IMAGE_CACHE = "pkk-images-v1";
var MAX_CACHED_IMAGES = 140;

var CORE_ASSETS = [
  "./",
  "./index.html",
  "./products.json",
  "./assets/logo/pittara-logo.webp",
  "./assets/icons/icon-192.png"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (cache) {
      return cache.addAll(CORE_ASSETS).catch(function () {});
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.filter(function (k) {
          return k.indexOf("pkk-") === 0 && k !== SHELL_CACHE && k !== IMAGE_CACHE;
        }).map(function (k) {
          return caches.delete(k);
        })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

function trimCache(cacheName, maxItems) {
  caches.open(cacheName).then(function (cache) {
    cache.keys().then(function (keys) {
      if (keys.length > maxItems) {
        var excess = keys.slice(0, keys.length - maxItems);
        excess.forEach(function (req) { cache.delete(req); });
      }
    });
  }).catch(function () {});
}

self.addEventListener("fetch", function (event) {
  var req = event.request;
  if (req.method !== "GET") return;

  var url;
  try {
    url = new URL(req.url);
  } catch (_) {
    return;
  }
  if (url.origin !== self.location.origin) return;

  var path = url.pathname;

  /* Network-first for HTML & products.json so GitHub Pages updates appear immediately */
  if (
    req.mode === "navigate" ||
    path === "/" ||
    path.endsWith("/index.html") ||
    path.endsWith("/products.json")
  ) {
    event.respondWith(
      fetch(req).then(function (networkRes) {
        if (networkRes && networkRes.ok) {
          var copy = networkRes.clone();
          caches.open(SHELL_CACHE).then(function (cache) {
            cache.put(req, copy);
          }).catch(function () {});
        }
        return networkRes;
      }).catch(function () {
        return caches.match(req).then(function (cached) {
          if (cached) return cached;
          if (req.mode === "navigate") return caches.match("./index.html");
          return new Response("", { status: 503, statusText: "Offline" });
        });
      })
    );
    return;
  }

  /* Cache-first with background refresh for WebP/PNG/JPG assets */
  if (path.indexOf("/assets/") !== -1) {
    event.respondWith(
      caches.open(IMAGE_CACHE).then(function (cache) {
        return cache.match(req).then(function (cached) {
          var fetchPromise = fetch(req).then(function (networkRes) {
            if (networkRes && networkRes.ok) {
              cache.put(req, networkRes.clone());
              trimCache(IMAGE_CACHE, MAX_CACHED_IMAGES);
            }
            return networkRes;
          }).catch(function () {
            return cached;
          });
          return cached || fetchPromise;
        });
      })
    );
  }
});
