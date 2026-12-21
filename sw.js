/* Playverse. Cache only this installation's self-contained app and its icons. */
'use strict';
const version = '8d4db2a45b8a8a578955';
const scope = self.registration.scope;
const prefix = 'playverse.shell.' + encodeURIComponent(new URL(scope).pathname) + '.';
const bucket = prefix + version;
const assets = [
  {
    "url": "./",
    "buildId": "9257f6929aac64a77139"
  },
  {
    "url": "icons/icon-192.png",
    "integrity": "sha256-gB57/82nMB6UMgN8ndI+tW4aKUwfHJsLTErnfXLrZw8="
  },
  {
    "url": "icons/icon-512.png",
    "integrity": "sha256-Fz1SYv9QtH4C6WIdDnjZDUHjeKSQ1zne597f8VL+tKI="
  },
  {
    "url": "icons/maskable-192.png",
    "integrity": "sha256-l7Zm8DyrM+zMhj4RBlOs+FMLD/0SsnZ9L9HxjE9P1Jw="
  },
  {
    "url": "icons/maskable-512.png",
    "integrity": "sha256-4MnrDkO6/OW2jXBc1qZZr/fMYVG0py6QgKmF937qcj8="
  },
  {
    "url": "icons/apple-touch-icon.png",
    "integrity": "sha256-G+d1hfmfqMYWIeADgfP+jU5Ls85t7wZIVxLlzdaLv0E="
  },
  {
    "url": "manifest.webmanifest",
    "integrity": "sha256-lvqEZcDOnxGRs9ZFTIRUS+AmCETDukLKYMhjWzz6HGQ="
  }
];
const shell = new Map(assets.map(entry => [new URL(entry.url, scope).href, entry]));
const explicitIndex = new URL('index.html', scope).href;
let repair;

async function verify() {
  if (!(await caches.has(bucket))) return false;
  const cache = await caches.open(bucket);
  const keys = new Set((await cache.keys()).map(key => key.url));
  return [...shell.keys()].every(url => keys.has(url));
}

async function validateApp(response, buildId) {
  // Netlify can inject snippets, and Git may rewrite newlines. Check the shell
  // identity without keeping a second decoded copy of all embedded media.
  if (response.status !== 200 || !/^text\/html\b/i.test(response.headers.get('Content-Type') || '')) return false;
  const reader = response.clone().body.getReader();
  const decode = new TextDecoder();
  let front = '';
  try {
    while (front.length < 65536) {
      const {done, value} = await reader.read();
      if (done) break;
      front += decode.decode(value.subarray(0, 65536 - front.length), {stream:true});
      const tag = front.match(/<html\b[^>]*>/i);
      if (tag) return tag[0].includes('data-pv-build="' + buildId + '"');
    }
    return false;
  } finally {
    reader.cancel().catch(() => {});
  }
}

async function download(entries) {
  // A new bucket becomes active only after every required entry is complete.
  const cache = await caches.open(bucket);
  const app = entries.find(([url]) => url === scope);
  const resources = entries.filter(([url]) => url !== scope);
  if (resources.length) await cache.addAll(resources.map(([url, item]) => new Request(url, {
    cache: 'reload',
    credentials: 'same-origin',
    mode: 'same-origin',
    integrity: item.integrity
  })));
  if (app) {
    const response = await fetch(scope, {cache:'reload', mode:'same-origin'});
    if (!await validateApp(response, app[1].buildId)) throw Error('Playverse build mismatch');
    await cache.put(scope, response);
  }
  if (!await verify()) throw Error('Incomplete offline copy');
}

async function ensure() {
  if (await verify()) return true;
  if (!repair) {
    repair = (async () => {
      const cache = await caches.open(bucket);
      const present = new Set((await cache.keys()).map(key => key.url));
      const missing = [...shell].filter(([url]) => !present.has(url));
      if (missing.length) await download(missing);
      return verify();
    })().finally(() => { repair = null; });
  }
  return repair;
}

const status = ready => ({type: 'PV_OFFLINE_STATUS', version, ready});

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    await download([...shell]);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    if (!await verify()) return;
    await self.clients.claim();
    const clients = await self.clients.matchAll({type:'window'});
    for (const client of clients) client.postMessage(status(true));
    const old = (await caches.keys()).filter(key => key.startsWith(prefix) && key !== bucket);
    await Promise.all(old.map(key => caches.delete(key)));
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type !== 'PV_OFFLINE_STATUS') return;
  const target = event.ports[0] || event.source;
  event.waitUntil((async () => {
    const ready = await ensure().catch(() => false);
    target?.postMessage(status(ready));
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  url.search = '';
  url.hash = '';
  const key = url.href === explicitIndex ? scope : url.href;
  if (!shell.has(key)) return;
  event.respondWith((async () => {
    const response = await caches.match(key, {cacheName: bucket, ignoreVary: true}).catch(() => null);
    if (response) return response;
    // Reconnect normally after storage eviction. The app requests a repair on load.
    return fetch(request);
  })());
});
