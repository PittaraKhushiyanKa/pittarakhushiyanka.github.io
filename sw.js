/* Pittara Khushiyan Ka — Resilient Offline Service Worker (v3)
 * Features: Cache-Stampede Protection (Request Coalescing), Network Timeout Deadlines,
 *           Bounded Image Cache Eviction, and Health Ping Support.
 */
"use strict";

var SW_VERSION = "3.0";
var SHELL_CACHE = "pkk-shell-v3";
var IMAGE_CACHE = "pkk-images-v3";
var MAX_CACHED_IMAGES = 160;
var SHELL_TIMEOUT_MS = 4500;
var ASSET_TIMEOUT_MS = 6500;

var CORE_ASSETS = [
  "./",
  "./index.html",
  "./products.json",
  "./assets/logo/pittara-logo.webp",
  "./assets/icons/icon-192.png"
];

/* In-flight request map for cache-stampede protection (request coalescing) */
var inFlightFetches = new Map();

function fetchWithTimeout(req, timeoutMs) {
  if (typeof AbortController === "undefined") {
    return fetch(req);
  }
  var ctrl = new AbortController();
  var timer = setTimeout(function () { ctrl.abort(); }, timeoutMs);
  return fetch(req, { signal: ctrl.signal }).then(function (res) {
    clearTimeout(timer);
    return res;
  }, function (err) {
    clearTimeout(timer);
    throw err;
  });
}

function coalescedFetch(cacheKey, req, timeoutMs) {
  var existing = inFlightFetches.get(cacheKey);
  if (existing) {
    return existing.then(function (res) { return res.clone(); });
  }
  var p = fetchWithTimeout(req, timeoutMs).then(function (res) {
    inFlightFetches.delete(cacheKey);
    return res;
  }, function (err) {
    inFlightFetches.delete(cacheKey);
    throw err;
  });
  inFlightFetches.set(cacheKey, p);
  return p.then(function (res) { return res.clone(); });
}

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

self.addEventListener("message", function (event) {
  if (!event.data || event.data.type !== "PKK_HEALTH") return;
  Promise.all([
    caches.open(SHELL_CACHE).then(function (c) { return c.keys(); }).catch(function () { return []; }),
    caches.open(IMAGE_CACHE).then(function (c) { return c.keys(); }).catch(function () { return []; })
  ]).then(function (res) {
    if (event.ports && event.ports[0]) {
      event.ports[0].postMessage({
        version: SW_VERSION,
        shellCache: SHELL_CACHE,
        shellCount: res[0].length,
        imageCache: IMAGE_CACHE,
        imageCount: res[1].length
      });
    }
  });
});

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
  var key = url.pathname + url.search;

  /* Network-first with timeout deadline + coalescing for HTML & products.json */
  if (
    req.mode === "navigate" ||
    path === "/" ||
    path.endsWith("/index.html") ||
    path.endsWith("/products.json")
  ) {
    event.respondWith(
      coalescedFetch("shell:" + key, req, SHELL_TIMEOUT_MS).then(function (networkRes) {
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

  /* Cache-first with coalesced background refresh for WebP/PNG/JPG assets */
  if (path.indexOf("/assets/") !== -1) {
    event.respondWith(
      caches.open(IMAGE_CACHE).then(function (cache) {
        return cache.match(req).then(function (cached) {
          var fetchPromise = coalescedFetch("asset:" + key, req, ASSET_TIMEOUT_MS).then(function (networkRes) {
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
