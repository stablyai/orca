type ImageHold = {
  count: number
  viewers: number
  expired: boolean
  invalidated?: { key: string; bytes: number }
}

const heldUrls = new Map<string, ImageHold>()
const pinnedKeys = new Map<string, number>()
const oversizedGraceUntil = new Map<string, number>()
let oversizedPruneTimer: ReturnType<typeof setTimeout> | null = null
let deferredPruneEpoch = 0
let deferredPruneScheduled = false

/** A viewer can keep its last decoded frame after a refocus has invalidated the cache key. */
export function holdLocalImageUrl(url: string, owner: 'viewer' | 'tile' = 'viewer'): () => void {
  const hold = heldUrls.get(url) ?? { count: 0, viewers: 0, expired: false }
  hold.count += 1
  hold.viewers += owner === 'viewer' ? 1 : 0
  heldUrls.set(url, hold)
  return () => {
    hold.count -= 1
    hold.viewers -= owner === 'viewer' ? 1 : 0
    if (hold.count === 0 && heldUrls.get(url) === hold) {
      heldUrls.delete(url)
      if (hold.expired) {
        URL.revokeObjectURL(url)
      }
    }
  }
}

export function markInvalidatedLocalImage(key: string, url: string, bytes: number): void {
  const hold = heldUrls.get(url)
  // A tile alone can't attest to a successful full decode. A failed viewer needs a fresh URL.
  if (hold?.viewers) {
    hold.invalidated = { key, bytes }
  }
}

export function* heldLocalImageUrls(key: string, bytes: number): Iterable<string> {
  for (const [url, hold] of heldUrls) {
    if (hold.invalidated?.key === key && hold.invalidated.bytes === bytes) {
      yield url
    }
  }
}

export function reclaimHeldLocalImageUrl(key: string, url: string): boolean {
  const hold = heldUrls.get(url)
  if (!hold?.viewers || hold.invalidated?.key !== key) {
    return false
  }
  hold.expired = false
  delete hold.invalidated
  return true
}

export function retireLocalImageUrl(url: string): void {
  const hold = heldUrls.get(url)
  if (hold) {
    hold.expired = true
  } else {
    URL.revokeObjectURL(url)
  }
}

export function pinLocalImageCacheKey(key: string): void {
  clearOversizedLocalImageGrace(key)
  pinnedKeys.set(key, (pinnedKeys.get(key) ?? 0) + 1)
}

export function unpinLocalImageCacheKey(key: string): boolean {
  const count = pinnedKeys.get(key)
  if (!count) {
    return false
  }
  if (count <= 1) {
    pinnedKeys.delete(key)
    oversizedGraceUntil.delete(key)
    return true
  }
  pinnedKeys.set(key, count - 1)
  return false
}

export function isLocalImageCacheKeyPinned(key: string): boolean {
  return pinnedKeys.has(key)
}

export function clearLocalImageCachePins(): void {
  for (const [url, hold] of heldUrls) {
    if (hold.expired) {
      URL.revokeObjectURL(url)
    }
  }
  heldUrls.clear()
  pinnedKeys.clear()
  oversizedGraceUntil.clear()
  deferredPruneEpoch += 1
  deferredPruneScheduled = false
  if (oversizedPruneTimer !== null) {
    clearTimeout(oversizedPruneTimer)
    oversizedPruneTimer = null
  }
}

export function releaseLocalImageCachePin(
  key: string,
  byteLength: number,
  maxUnpinnedBytes: number,
  graceMs: number,
  now: number,
  cache: Map<string, string>,
  onExpire: () => void
): void {
  if (!unpinLocalImageCacheKey(key)) {
    return
  }
  // Preserve bounded grace on unpin so offscreen virtualization or handoff does not drop >32 MiB attachments immediately.
  if (byteLength > maxUnpinnedBytes && cache.has(key)) {
    protectOversizedLocalImage(key, now + graceMs, now, cache, onExpire)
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

export function clearOversizedLocalImageGrace(key: string): void {
  if (
    oversizedGraceUntil.delete(key) &&
    oversizedGraceUntil.size === 0 &&
    oversizedPruneTimer !== null
  ) {
    clearTimeout(oversizedPruneTimer)
    oversizedPruneTimer = null
  }
}

export function protectOversizedLocalImage(
  key: string,
  until: number,
  now: number,
  cache: Map<string, string>,
  onExpire: () => void
): void {
  oversizedGraceUntil.set(key, until)
  scheduleOversizedLocalImagePrune(now, cache, onExpire)
}

export function isOversizedLocalImageProtected(key: string, now: number): boolean {
  const until = oversizedGraceUntil.get(key)
  if (until === undefined) {
    return false
  }
  if (until <= now) {
    oversizedGraceUntil.delete(key)
    return false
  }
  return true
}

export function scheduleOversizedLocalImagePrune(
  now: number,
  cache: Map<string, string>,
  onExpire: () => void
): void {
  if (oversizedPruneTimer !== null) {
    clearTimeout(oversizedPruneTimer)
    oversizedPruneTimer = null
  }
  let nextExpiry = Number.POSITIVE_INFINITY
  for (const [key, until] of oversizedGraceUntil) {
    if (!cache.has(key) || isLocalImageCacheKeyPinned(key)) {
      oversizedGraceUntil.delete(key)
      continue
    }
    if (until < nextExpiry) {
      nextExpiry = until
    }
  }
  if (nextExpiry === Number.POSITIVE_INFINITY) {
    return
  }
  oversizedPruneTimer = setTimeout(
    () => {
      oversizedPruneTimer = null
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
      (now !== undefined && isOversizedLocalImageProtected(key, now))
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

export function measureLocalImageCacheUsage(
  cache: Map<string, string>,
  bytesByKey: Map<string, number>,
  excludeKey?: string,
  now?: number
): { pinnedBytes: number; unpinnedBytes: number; unpinnedEntries: number } {
  let pinnedBytes = 0
  let unpinnedBytes = 0
  let unpinnedEntries = 0
  for (const key of cache.keys()) {
    if (key === excludeKey) {
      continue
    }
    const bytes = bytesByKey.get(key) ?? 0
    if (
      isLocalImageCacheKeyPinned(key) ||
      (now !== undefined && isOversizedLocalImageProtected(key, now))
    ) {
      pinnedBytes += bytes
    } else {
      unpinnedBytes += bytes
      unpinnedEntries += 1
    }
  }
  return { pinnedBytes, unpinnedBytes, unpinnedEntries }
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
  clearOversizedLocalImageGrace(key)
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
  // Discard orphaned entries and expired oversized unpinned entries first so one large image never flushes thumbnails.
  for (const [key, byteLength] of bytesByKey) {
    if (!cache.has(key)) {
      bytesByKey.delete(key)
      oversizedGraceUntil.delete(key)
      evictedKeys.push(key)
    } else if (
      !isLocalImageCacheKeyPinned(key) &&
      byteLength > limits.maxUnpinnedBytes &&
      !isOversizedLocalImageProtected(key, now)
    ) {
      evictLocalImageCacheKey(cache, bytesByKey, key, evictedKeys)
    }
  }
  let { pinnedBytes, unpinnedBytes, unpinnedEntries } = measureLocalImageCacheUsage(
    cache,
    bytesByKey,
    undefined,
    now
  )
  while (
    unpinnedEntries > limits.maxUnpinnedEntries ||
    unpinnedBytes > limits.maxUnpinnedBytes ||
    pinnedBytes + unpinnedBytes > limits.maxPinnedBytes
  ) {
    const key = findUnpinnedLocalImageEvictionCandidate(
      cache,
      bytesByKey,
      limits.maxUnpinnedBytes,
      undefined,
      now
    )
    if (key === undefined) {
      break
    }
    unpinnedBytes -= evictLocalImageCacheKey(cache, bytesByKey, key, evictedKeys)
    unpinnedEntries -= 1
  }
  scheduleOversizedLocalImagePrune(now, cache, onExpire)
  return evictedKeys
}
