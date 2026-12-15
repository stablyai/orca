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
  // Keep recently unpinned images warm through the scroll grace window (bounded by total cache cap).
  if (cache.has(key)) {
    protectLocalImageGrace(key, now + graceMs, now, cache, onExpire)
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

export function pruneExpiredLocalImageGraceEntries(
  cache: Map<string, string>,
  bytesByKey: Map<string, number>,
  maxUnpinnedBytes: number,
  now: number,
  evictedKeys: string[]
): void {
  for (const [key, until] of graceUntil) {
    if (!cache.has(key) || isLocalImageCacheKeyPinned(key)) {
      graceUntil.delete(key)
      continue
    }
    if (until <= now) {
      graceUntil.delete(key)
      if ((bytesByKey.get(key) ?? 0) > maxUnpinnedBytes) {
        evictLocalImageCacheKey(cache, bytesByKey, key, evictedKeys)
      }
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
  let nextExpiry = Number.POSITIVE_INFINITY
  for (const [key, until] of graceUntil) {
    if (!cache.has(key) || isLocalImageCacheKeyPinned(key)) {
      graceUntil.delete(key)
      continue
    }
    if (until < nextExpiry) {
      nextExpiry = until
    }
  }
  if (nextExpiry === Number.POSITIVE_INFINITY) {
    return
  }
  gracePruneTimer = setTimeout(
    () => {
      gracePruneTimer = null
      onExpire()
    },
    Math.max(1, nextExpiry - now)
  )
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
    } else if (now !== undefined && isLocalImageGraceProtected(key, now)) {
      graceBytes += bytes
    } else {
      unpinnedBytes += bytes
      unpinnedEntries += 1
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
    URL.revokeObjectURL(url)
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
  pruneExpiredLocalImageGraceEntries(cache, bytesByKey, limits.maxUnpinnedBytes, now, evictedKeys)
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
        ? (findGraceLocalImageEvictionCandidate(cache, undefined, now) ??
          findUnpinnedLocalImageEvictionCandidate(
            cache,
            bytesByKey,
            limits.maxUnpinnedBytes,
            undefined,
            now
          ))
        : (findUnpinnedLocalImageEvictionCandidate(
            cache,
            bytesByKey,
            limits.maxUnpinnedBytes,
            undefined,
            now
          ) ??
          (overTotal ? findGraceLocalImageEvictionCandidate(cache, undefined, now) : undefined))
    if (candidate === undefined) {
      break
    }
    const wasProtected = isLocalImageGraceProtected(candidate, now)
    const evictedBytes = evictLocalImageCacheKey(cache, bytesByKey, candidate, evictedKeys)
    if (wasProtected) {
      graceBytes -= evictedBytes
    } else {
      unpinnedBytes -= evictedBytes
      unpinnedEntries -= 1
    }
    totalBytes -= evictedBytes
  }
  scheduleLocalImageGracePrune(now, cache, onExpire)
  return evictedKeys
}
