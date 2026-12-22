import {
  evictLocalImageCacheKey,
  findGraceLocalImageEvictionCandidate,
  findUnpinnedLocalImageEvictionCandidate,
  isLocalImageGraceProtected,
  measureLocalImageCacheUsage,
  pruneLocalImageGraceEntries
} from './local-image-cache-pinning'

export function evictForLocalImageAdmission(args: {
  cache: Map<string, string>
  bytesByKey: Map<string, number>
  key: string
  byteLength: number
  pinned: boolean
  oversizedUnpinned: boolean
  now: number
  maxUnpinnedEntries: number
  maxUnpinnedBytes: number
  maxPinnedBytes: number
  evictedKeys: string[]
}): boolean {
  const {
    cache,
    bytesByKey,
    key,
    byteLength,
    pinned,
    oversizedUnpinned,
    now,
    maxUnpinnedEntries,
    maxUnpinnedBytes,
    maxPinnedBytes,
    evictedKeys
  } = args
  pruneLocalImageGraceEntries(cache, bytesByKey, args, now, evictedKeys, key)
  const { pinnedBytes, graceBytes, unpinnedBytes, unpinnedEntries } = measureLocalImageCacheUsage(
    cache,
    bytesByKey,
    key,
    now
  )
  if (pinnedBytes + byteLength > maxPinnedBytes) {
    return false
  }
  let projectedTotalBytes = pinnedBytes + graceBytes + unpinnedBytes + byteLength
  let projectedUnpinnedBytes = unpinnedBytes + (pinned || oversizedUnpinned ? 0 : byteLength)
  let projectedUnpinnedEntries = unpinnedEntries + (pinned ? 0 : 1)
  let remainingOrdinaryBytes = unpinnedBytes

  while (
    projectedUnpinnedEntries > maxUnpinnedEntries ||
    projectedUnpinnedBytes > maxUnpinnedBytes ||
    projectedTotalBytes > maxPinnedBytes
  ) {
    const overEntries = projectedUnpinnedEntries > maxUnpinnedEntries
    const overUnpinned = overEntries || projectedUnpinnedBytes > maxUnpinnedBytes
    const overTotal = projectedTotalBytes > maxPinnedBytes
    const totalDeficit = projectedTotalBytes - maxPinnedBytes
    // Under total pressure, if all ordinary candidates combined cannot cover the deficit, drop the oldest grace blob first.
    const candidate =
      !overUnpinned && overTotal && remainingOrdinaryBytes < totalDeficit
        ? (findGraceLocalImageEvictionCandidate(cache, key, now) ??
          findUnpinnedLocalImageEvictionCandidate(cache, bytesByKey, maxUnpinnedBytes, key, now))
        : (findUnpinnedLocalImageEvictionCandidate(cache, bytesByKey, maxUnpinnedBytes, key, now) ??
          (overTotal || overEntries
            ? findGraceLocalImageEvictionCandidate(cache, key, now)
            : undefined))
    if (candidate === undefined) {
      return false
    }
    const wasProtected = isLocalImageGraceProtected(candidate, now)
    const candidateBytes = evictLocalImageCacheKey(cache, bytesByKey, candidate, evictedKeys)
    projectedUnpinnedEntries -= 1
    if (!wasProtected) {
      projectedUnpinnedBytes -= candidateBytes
      remainingOrdinaryBytes -= candidateBytes
    }
    projectedTotalBytes -= candidateBytes
  }
  return true
}
