import { clearLocalImageUrlHolds, retireLocalImageUrl } from './local-image-blob-revocation'

export { holdLocalImageUrl } from './local-image-blob-revocation'

const pinnedKeys = new Map<string, number>()
const graceUntil = new Map<string, number>()
let gracePruneTimer: ReturnType<typeof setTimeout> | null = null
let deferredPruneEpoch = 0
let deferredPruneScheduled = false

export function pinLocalImageCacheKey(key: string): void {
  clearLocalImageGrace(key)
  pinnedKeys.set(key, (pinnedKeys.get(key) ?? 0) + 1)
}

export function unpinLocalImageCacheKey(key: string): boolean {
  const count = pinnedKeys.get(key)
  if (!count) {
    return false
  }
  if (count <= 1) {
    pinnedKeys.delete(key)
    graceUntil.delete(key)
    return true
  }
  pinnedKeys.set(key, count - 1)
  return false
}

export function isLocalImageCacheKeyPinned(key: string): boolean {
  return pinnedKeys.has(key)
}

export function clearLocalImageCachePins(): void {
  clearLocalImageUrlHolds()
  pinnedKeys.clear()
  graceUntil.clear()
  deferredPruneEpoch += 1
  deferredPruneScheduled = false
  if (gracePruneTimer !== null) {
    clearTimeout(gracePruneTimer)
    gracePruneTimer = null
  }
}

export function releaseLocalImageCachePin(
  key: string,
  graceMs: number,
  now: number,
  cache: Map<string, string>,
  onExpire: () => void
): void {
  if (!unpinLocalImageCacheKey(key)) {
    return
  }
  // The deferred prune schedules expiry once for the whole release batch.
  if (cache.has(key)) {
    graceUntil.set(key, now + graceMs)
  }
  scheduleDeferredLocalImageCachePrune(onExpire)
}

export function scheduleDeferredLocalImageCachePrune(prune: () => void): void {
  if (deferredPruneScheduled) {
    return
  }
  deferredPruneScheduled = true
  const epoch = deferredPruneEpoch
  // Defer pruning past the current commit so a replacing component can acquire its pin before eviction.
  queueMicrotask(() => {
    deferredPruneScheduled = false
    if (epoch === deferredPruneEpoch) {
      prune()
    }
  })
}

export function clearLocalImageGrace(key: string): void {
  if (graceUntil.delete(key) && graceUntil.size === 0 && gracePruneTimer !== null) {
    clearTimeout(gracePruneTimer)
    gracePruneTimer = null
  }
}

export function protectLocalImageGrace(
  key: string,
  until: number,
  now: number,
  cache: Map<string, string>,
  onExpire: () => void
): void {
  graceUntil.delete(key)
  graceUntil.set(key, until)
  scheduleLocalImageGracePrune(now, cache, onExpire)
}

/** Pure deadline check: never mutates `graceUntil`, so measurements cannot orphan expired blobs. */
export function isLocalImageGraceProtected(key: string, now: number): boolean {
  const until = graceUntil.get(key)
  return until !== undefined && until > now
}

export function pruneLocalImageGraceEntries(
  cache: Map<string, string>,
  bytesByKey: Map<string, number>,
  limits: { maxUnpinnedBytes: number; maxUnpinnedEntries: number },
  now: number,
  evictedKeys: string[],
  excludeKey?: string
): void {
  for (const [key, until] of graceUntil) {
    if (!cache.has(key) || isLocalImageCacheKeyPinned(key)) {
      graceUntil.delete(key)
      continue
    }
    if (until <= now) {
      graceUntil.delete(key)
      if ((bytesByKey.get(key) ?? 0) > limits.maxUnpinnedBytes) {
        evictLocalImageCacheKey(cache, bytesByKey, key, evictedKeys)
      }
    }
  }
  // Drain a large release in order before looking for individual LRU victims.
  for (const key of graceUntil.keys()) {
    if (graceUntil.size <= limits.maxUnpinnedEntries) {
      break
    }
    if (key !== excludeKey) {
      evictLocalImageCacheKey(cache, bytesByKey, key, evictedKeys)
    }
  }
}

export function scheduleLocalImageGracePrune(
  now: number,
  cache: Map<string, string>,
  onExpire: () => void
): void {
  if (gracePruneTimer !== null) {
    clearTimeout(gracePruneTimer)
    gracePruneTimer = null
  }
  // All entries have the same grace period, so the first live key expires first.
  for (const [key, until] of graceUntil) {
    if (!cache.has(key) || isLocalImageCacheKeyPinned(key)) {
      graceUntil.delete(key)
      continue
    }
    gracePruneTimer = setTimeout(
      () => {
        gracePruneTimer = null
        onExpire()
      },
      Math.max(1, until - now)
    )
    break
  }
}

export function findUnpinnedLocalImageEvictionCandidate(
  cache: Map<string, string>,
  bytesByKey: Map<string, number>,
  maxUnpinnedBytes: number,
  excludeKey?: string,
  now?: number
): string | undefined {
  let oldest: string | undefined
  for (const key of cache.keys()) {
    if (
      key === excludeKey ||
      isLocalImageCacheKeyPinned(key) ||
      (now !== undefined && isLocalImageGraceProtected(key, now))
    ) {
      continue
    }
    if ((bytesByKey.get(key) ?? 0) > maxUnpinnedBytes) {
      return key
    }
    oldest ??= key
  }
  return oldest
}

export function findGraceLocalImageEvictionCandidate(
  cache: Map<string, string>,
  excludeKey?: string,
  now?: number
): string | undefined {
  for (const key of graceUntil.keys()) {
    if (
      key === excludeKey ||
      !cache.has(key) ||
      isLocalImageCacheKeyPinned(key) ||
      (now !== undefined && !isLocalImageGraceProtected(key, now))
    ) {
      continue
    }
    return key
  }
  return undefined
}

export function measureLocalImageCacheUsage(
  cache: Map<string, string>,
  bytesByKey: Map<string, number>,
  excludeKey?: string,
  now?: number
): {
  pinnedBytes: number
  graceBytes: number
  unpinnedBytes: number
  unpinnedEntries: number
} {
  let pinnedBytes = 0
  let graceBytes = 0
  let unpinnedBytes = 0
  let unpinnedEntries = 0
  for (const key of cache.keys()) {
    if (key === excludeKey) {
      continue
    }
    const bytes = bytesByKey.get(key) ?? 0
    if (isLocalImageCacheKeyPinned(key)) {
      pinnedBytes += bytes
      continue
    }
    unpinnedEntries += 1
    if (now !== undefined && isLocalImageGraceProtected(key, now)) {
      graceBytes += bytes
    } else {
      unpinnedBytes += bytes
    }
  }
  return { pinnedBytes, graceBytes, unpinnedBytes, unpinnedEntries }
}

export function evictLocalImageCacheKey(
  cache: Map<string, string>,
  bytesByKey: Map<string, number>,
  key: string,
  evictedKeys: string[]
): number {
  const url = cache.get(key)
  const byteLength = bytesByKey.get(key) ?? 0
  cache.delete(key)
  bytesByKey.delete(key)
  clearLocalImageGrace(key)
  evictedKeys.push(key)
  if (url) {
    retireLocalImageUrl(url)
  }
  return byteLength
}

export function pruneLocalImageCacheEntries(
  cache: Map<string, string>,
  bytesByKey: Map<string, number>,
  limits: { maxUnpinnedEntries: number; maxUnpinnedBytes: number; maxPinnedBytes: number },
  now: number,
  onExpire: () => void
): string[] {
  const evictedKeys: string[] = []
  pruneLocalImageGraceEntries(cache, bytesByKey, limits, now, evictedKeys)
  // Discard orphaned entries and expired oversized unpinned entries first so one large image never flushes thumbnails.
  for (const [key, byteLength] of bytesByKey) {
    if (!cache.has(key)) {
      bytesByKey.delete(key)
      graceUntil.delete(key)
      evictedKeys.push(key)
    } else if (
      !isLocalImageCacheKeyPinned(key) &&
      byteLength > limits.maxUnpinnedBytes &&
      !isLocalImageGraceProtected(key, now)
    ) {
      evictLocalImageCacheKey(cache, bytesByKey, key, evictedKeys)
    }
  }
  let { pinnedBytes, graceBytes, unpinnedBytes, unpinnedEntries } = measureLocalImageCacheUsage(
    cache,
    bytesByKey,
    undefined,
    now
  )
  let totalBytes = pinnedBytes + graceBytes + unpinnedBytes
  const ordinaryCandidate = () =>
    findUnpinnedLocalImageEvictionCandidate(
      cache,
      bytesByKey,
      limits.maxUnpinnedBytes,
      undefined,
      now
    )
  const graceCandidate = () => findGraceLocalImageEvictionCandidate(cache, undefined, now)
  while (
    unpinnedEntries > limits.maxUnpinnedEntries ||
    unpinnedBytes > limits.maxUnpinnedBytes ||
    totalBytes > limits.maxPinnedBytes
  ) {
    const overUnpinned =
      unpinnedEntries > limits.maxUnpinnedEntries || unpinnedBytes > limits.maxUnpinnedBytes
    const overTotal = totalBytes > limits.maxPinnedBytes
    const totalDeficit = totalBytes - limits.maxPinnedBytes
    const candidate =
      !overUnpinned && overTotal && unpinnedBytes < totalDeficit
        ? (graceCandidate() ?? ordinaryCandidate())
        : (ordinaryCandidate() ?? (overTotal ? graceCandidate() : undefined))
    if (candidate === undefined) {
      break
    }
    const wasProtected = isLocalImageGraceProtected(candidate, now)
    const evictedBytes = evictLocalImageCacheKey(cache, bytesByKey, candidate, evictedKeys)
    if (!wasProtected) {
      unpinnedBytes -= evictedBytes
    }
    unpinnedEntries -= 1
    totalBytes -= evictedBytes
  }
  scheduleLocalImageGracePrune(now, cache, onExpire)
  return evictedKeys
}
