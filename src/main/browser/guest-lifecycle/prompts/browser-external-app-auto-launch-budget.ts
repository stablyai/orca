// A saved "Always allow" opens apps without a click at most 3 at once, then 1 per 20 s, per
// remembered site and scheme; past that the page asks again.
const BURST = 3
const REFILL_MS = 20_000
// Bounds memory when many allowed sites open apps; a full bucket is the same as no bucket.
const MAX_BUCKETS = 256

type Bucket = { tokens: number; lastRefillMs: number }

// Insertion order is last-debit order, so the overflow scan meets long-idle buckets first.
const buckets = new Map<string, Bucket>()

function refill(bucket: Bucket, nowMs: number): void {
  bucket.tokens = Math.min(
    BURST,
    bucket.tokens + Math.max(0, nowMs - bucket.lastRefillMs) / REFILL_MS
  )
  // Keeps the fractional remainder, so frequent attempts never starve the refill.
  bucket.lastRefillMs = nowMs
}

// Only a refilled bucket may go: dropping one still owed tokens would hand its site a fresh burst.
function evictFullBucket(nowMs: number): boolean {
  for (const [key, bucket] of buckets) {
    refill(bucket, nowMs)
    if (bucket.tokens === BURST) {
      buckets.delete(key)
      return true
    }
  }
  return false
}

/**
 * Spends one unasked launch for `key` (`scope`, site and scheme), or returns false so the page
 * asks instead. Call only after the request is otherwise entitled: refusals never allocate.
 */
export function takeBrowserExternalAppAutoLaunch(key: string): boolean {
  // Monotonic: a wall-clock change must neither refill nor freeze the budget.
  const nowMs = performance.now()
  let bucket = buckets.get(key)
  if (bucket) {
    refill(bucket, nowMs)
  } else {
    if (buckets.size >= MAX_BUCKETS && !evictFullBucket(nowMs)) {
      return false
    }
    bucket = { tokens: BURST, lastRefillMs: nowMs }
  }
  if (bucket.tokens < 1) {
    return false
  }
  bucket.tokens -= 1
  buckets.delete(key)
  buckets.set(key, bucket)
  return true
}
