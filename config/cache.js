const crypto = require('crypto');

// Public catalog data (products, services, settings) is read far more often
// than it changes. Keeping one serialized copy in memory bounds Firestore
// reads to a single refresh per TTL window per server instance, no matter
// how many visitors hit the API. Expired entries are served immediately
// while a single background refresh runs (stale-while-revalidate), so
// visitors never wait on the database and concurrent misses collapse into
// one query (single-flight).
//
// The serialized body + ETag are cached alongside the data so repeated
// requests do not re-stringify large Base64 images, and conditional
// requests are answered with 304 Not Modified.

const DEFAULT_TTL_MS = 5 * 60 * 1000;
const ERROR_COOLDOWN_MS = 30 * 1000;
// `no-cache` does not mean "do not store": the browser keeps the response but
// must revalidate it with the ETag before using it. Unchanged data costs one
// tiny 304 (answered from this in-memory cache, no Firestore read), while any
// change made in the admin panel is visible on the very next request instead
// of waiting for a max-age window to expire.
const DEFAULT_PUBLIC_CACHE_CONTROL = 'public, no-cache';

const entries = new Map();

function serialize(value) {
  const body = JSON.stringify(value);
  const etag = `W/"${crypto.createHash('sha1').update(body).digest('base64url')}"`;
  return { value, body, etag };
}

function refresh(key, loader, entry, ttlMs) {
  if (entry.inflight) return entry.inflight;

  entry.inflight = (async () => {
    try {
      const payload = serialize(await loader());
      entry.payload = payload;
      entry.expiresAt = Date.now() + ttlMs;
      entry.failedAt = 0;
      return payload;
    } catch (error) {
      entry.failedAt = Date.now();
      if (entry.payload) {
        console.error(`[cache] Refresh failed for "${key}", serving stale copy:`, error.message || error);
        return entry.payload;
      }
      throw error;
    } finally {
      entry.inflight = null;
    }
  })();

  return entry.inflight;
}

async function getCachedPayload(key, loader, { ttlMs = DEFAULT_TTL_MS } = {}) {
  let entry = entries.get(key);
  if (!entry) {
    entry = { payload: null, expiresAt: 0, failedAt: 0, inflight: null };
    entries.set(key, entry);
  }

  const now = Date.now();
  if (entry.payload && now < entry.expiresAt) {
    return entry.payload;
  }

  if (entry.payload) {
    // Stale copy available: answer right away and refresh in the background.
    const coolingDown = entry.failedAt && now - entry.failedAt < ERROR_COOLDOWN_MS;
    if (!coolingDown) {
      refresh(key, loader, entry, ttlMs).catch(() => {});
    }
    return entry.payload;
  }

  return refresh(key, loader, entry, ttlMs);
}

async function getCachedValue(key, loader, options) {
  const payload = await getCachedPayload(key, loader, options);
  return payload.value;
}

// Sends a cached JSON response with ETag / 304 support and public cache
// headers. `select` can reshape the cached value for this request only
// (for example to apply limit/offset without touching the cached copy).
async function sendCachedJson(req, res, key, loader, options = {}) {
  const {
    ttlMs,
    cacheControl = DEFAULT_PUBLIC_CACHE_CONTROL,
    select,
  } = options;

  const payload = await getCachedPayload(key, loader, { ttlMs });
  let { body, etag } = payload;

  if (select) {
    const selected = select(payload.value);
    if (selected !== payload.value) {
      ({ body, etag } = serialize(selected));
    }
  }

  res.set('Cache-Control', cacheControl);
  res.set('ETag', etag);

  if (req.fresh) {
    return res.status(304).end();
  }

  res.type('application/json');
  return res.status(200).send(body);
}

// Removes every cache entry whose key equals `prefix` or starts with `prefix:`.
function invalidate(prefix) {
  if (!prefix) {
    entries.clear();
    return;
  }
  for (const key of entries.keys()) {
    if (key === prefix || key.startsWith(`${prefix}:`)) {
      entries.delete(key);
    }
  }
}

// Applies optional ?limit=&offset= windowing to a list response. Without
// those query params the full list is returned (unchanged API contract).
function selectListWindow(items, query = {}) {
  const limit = Number.parseInt(query.limit, 10);
  const offset = Number.parseInt(query.offset, 10);
  const hasLimit = Number.isFinite(limit) && limit > 0;
  const hasOffset = Number.isFinite(offset) && offset > 0;
  if (!hasLimit && !hasOffset) return items;

  const safeLimit = hasLimit ? Math.min(limit, 200) : undefined;
  const start = hasOffset ? offset : 0;
  return items.slice(start, safeLimit ? start + safeLimit : undefined);
}

module.exports = {
  DEFAULT_PUBLIC_CACHE_CONTROL,
  getCachedPayload,
  getCachedValue,
  sendCachedJson,
  invalidate,
  selectListWindow,
};
