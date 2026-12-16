import {
  clearLocalImageCachePins,
  clearOversizedLocalImageGrace,
  evictLocalImageCacheKey,
  findUnpinnedLocalImageEvictionCandidate,
  isLocalImageCacheKeyPinned,
  isOversizedLocalImageProtected,
  measureLocalImageCacheUsage,
  protectOversizedLocalImage,
  pruneLocalImageCacheEntries,
  releaseLocalImageCachePin
} from './local-image-cache-pinning'
import {
  BLOB_URL_REVOCATION_GRACE_MS,
  monotonicNow,
  retireLocalImageUrl,
  revokeAllPendingBlobUrls,
  scheduleBlobUrlRevocation
} from './local-image-blob-revocation'
import {
  clearLocalImageCacheKeyListeners,
  notifyLocalImageCacheKeyListeners as notifyKeyListeners,
  notifyLocalImageCacheKeysListeners as notifyKeysListeners,
  requestLocalImageRetry
} from './local-image-cache-key-listeners'
import { isCommittedAgentSessionAttachmentPath } from '../../../../../shared/agent-session/agent-session-attachments'

export { isPendingLocalImageRevocation } from './local-image-blob-revocation'
export {
  getLocalImageRetryRevision,
  subscribeToLocalImageCacheKey
} from './local-image-cache-key-listeners'

const BLOB_URL_CACHE_MAX_SIZE = 48
// Reusable unpinned cache ceiling; active pinned views share a higher cap so visible images and 50 MiB attachments still display.
const BLOB_URL_CACHE_MAX_BYTES = 32 * 1024 * 1024
const BLOB_URL_CACHE_PINNED_MAX_BYTES = 128 * 1024 * 1024

export const blobUrlCache = new Map<string, string>()
const blobUrlCacheBytes = new Map<string, number>()
export const inFlightBlobUrlLoads = new Map<string, Promise<string | null>>()

let cacheGeneration = 0
const cacheListeners = new Set<() => void>()

function pruneImageCache(): void {
  const evictedKeys = pruneLocalImageCacheEntries(
    blobUrlCache,
    blobUrlCacheBytes,
    {
      maxUnpinnedEntries: BLOB_URL_CACHE_MAX_SIZE,
      maxUnpinnedBytes: BLOB_URL_CACHE_MAX_BYTES,
      maxPinnedBytes: BLOB_URL_CACHE_PINNED_MAX_BYTES
    },
    monotonicNow(),
    pruneImageCache
  )
  notifyKeysListeners(evictedKeys)
}

/** The bytes read for a cached image; undefined once it is no longer cached. */
export function getCachedLocalImageBytes(key: string): number | undefined {
  return blobUrlCacheBytes.get(key)
}

/** Whether `cacheLocalImageBlob` would admit this many bytes now, evicting every unpinned entry if it
 *  had to: lets a reader refuse a photo-sized payload before spending time decoding it. */
export function localImageBlobFits(key: string, byteLength: number): boolean {
  return (
    byteLength <= BLOB_URL_CACHE_PINNED_MAX_BYTES &&
    measureLocalImageCacheUsage(blobUrlCache, blobUrlCacheBytes, key).pinnedBytes + byteLength <=
      BLOB_URL_CACHE_PINNED_MAX_BYTES
  )
}

export function cacheLocalImageBlob(key: string, url: string, byteLength: number): boolean {
  if (byteLength > BLOB_URL_CACHE_PINNED_MAX_BYTES) {
    retireLocalImageUrl(url)
    return false
  }
  const now = monotonicNow()
  const pinned = isLocalImageCacheKeyPinned(key)
  // Large uploads (up to 50 MiB) are seeded just before mounting; protect each until its grace deadline or first pin.
  const oversizedUnpinned = !pinned && byteLength > BLOB_URL_CACHE_MAX_BYTES
  const previousUrl = blobUrlCache.get(key)
  const { pinnedBytes, unpinnedBytes, unpinnedEntries } = measureLocalImageCacheUsage(
    blobUrlCache,
    blobUrlCacheBytes,
    key,
    now
  )
  let projectedTotalBytes = pinnedBytes + unpinnedBytes + byteLength
  let projectedUnpinnedBytes = unpinnedBytes + (pinned || oversizedUnpinned ? 0 : byteLength)
  let projectedUnpinnedEntries = unpinnedEntries + (pinned || oversizedUnpinned ? 0 : 1)

  const evictedKeys: string[] = []
  while (
    projectedUnpinnedEntries > BLOB_URL_CACHE_MAX_SIZE ||
    (!oversizedUnpinned && projectedUnpinnedBytes > BLOB_URL_CACHE_MAX_BYTES) ||
    projectedTotalBytes > BLOB_URL_CACHE_PINNED_MAX_BYTES
  ) {
    const overTotal = projectedTotalBytes > BLOB_URL_CACHE_PINNED_MAX_BYTES
    const candidate =
      findUnpinnedLocalImageEvictionCandidate(
        blobUrlCache,
        blobUrlCacheBytes,
        BLOB_URL_CACHE_MAX_BYTES,
        key,
        now
      ) ??
      (overTotal
        ? findUnpinnedLocalImageEvictionCandidate(
            blobUrlCache,
            blobUrlCacheBytes,
            BLOB_URL_CACHE_MAX_BYTES,
            key
          )
        : undefined)
    if (candidate === undefined) {
      retireLocalImageUrl(url)
      notifyKeysListeners(evictedKeys)
      return false
    }
    const wasProtected = isOversizedLocalImageProtected(candidate, now)
    const candidateBytes = evictLocalImageCacheKey(
      blobUrlCache,
      blobUrlCacheBytes,
      candidate,
      evictedKeys
    )
    if (!wasProtected) {
      projectedUnpinnedEntries -= 1
      projectedUnpinnedBytes -= candidateBytes
    }
    projectedTotalBytes -= candidateBytes
  }
  if (previousUrl !== undefined && previousUrl !== url) {
    retireLocalImageUrl(previousUrl)
  }
  blobUrlCacheBytes.delete(key)
  blobUrlCacheBytes.set(key, byteLength)
  blobUrlCache.delete(key)
  blobUrlCache.set(key, url)
  if (oversizedUnpinned) {
    protectOversizedLocalImage(
      key,
      now + BLOB_URL_REVOCATION_GRACE_MS,
      now,
      blobUrlCache,
      pruneImageCache
    )
  } else {
    clearOversizedLocalImageGrace(key)
  }
  notifyKeysListeners(evictedKeys)
  notifyKeyListeners(key)
  return true
}

export function getLocalImageCacheGeneration(): number {
  return cacheGeneration
}

export function touchLocalImageCache(key: string): void {
  clearOversizedLocalImageGrace(key)
  const url = blobUrlCache.get(key)
  if (url !== undefined) {
    blobUrlCache.delete(key)
    blobUrlCache.set(key, url)
  }
}

export function unpinLocalImageCache(key: string): void {
  releaseLocalImageCachePin(
    key,
    blobUrlCacheBytes.get(key) ?? 0,
    BLOB_URL_CACHE_MAX_BYTES,
    BLOB_URL_REVOCATION_GRACE_MS,
    monotonicNow(),
    blobUrlCache,
    pruneImageCache
  )
}

export function subscribeToLocalImageCacheInvalidation(listener: () => void): () => void {
  cacheListeners.add(listener)
  return () => cacheListeners.delete(listener)
}

/** Committed chat attachments never change, so a re-read on focus would only download them again. */
export function isImmutableLocalImageCacheKey(key: string): boolean {
  return isCommittedAgentSessionAttachmentPath(key.slice(key.lastIndexOf('\0') + 1))
}

export function retryLocalImage(key: string, url: string | undefined): void {
  if (blobUrlCache.get(key) !== url) {
    return
  }
  if (url) {
    evictLocalImageCacheKey(blobUrlCache, blobUrlCacheBytes, key, [])
  }
  requestLocalImageRetry(key)
}

export function invalidateLocalImageCache(): void {
  const staleEntries: [string, string, number][] = []
  for (const [key, url] of blobUrlCache) {
    if (!isImmutableLocalImageCacheKey(key)) {
      staleEntries.push([key, url, blobUrlCacheBytes.get(key) ?? 0])
      blobUrlCache.delete(key)
      blobUrlCacheBytes.delete(key)
      clearOversizedLocalImageGrace(key)
    }
  }
  for (const key of inFlightBlobUrlLoads.keys()) {
    if (!isImmutableLocalImageCacheKey(key)) {
      inFlightBlobUrlLoads.delete(key)
    }
  }
  if (staleEntries.length > 0) {
    scheduleBlobUrlRevocation(staleEntries)
  }
  cacheGeneration += 1
  for (const listener of cacheListeners) {
    listener()
  }
  for (const [key] of staleEntries) {
    notifyKeyListeners(key)
  }
}

export function resetLocalImageCacheState(): void {
  revokeAllPendingBlobUrls()
  for (const url of blobUrlCache.values()) {
    URL.revokeObjectURL(url)
  }
  blobUrlCache.clear()
  blobUrlCacheBytes.clear()
  clearLocalImageCachePins()
  inFlightBlobUrlLoads.clear()
  cacheGeneration = 0
  cacheListeners.clear()
  clearLocalImageCacheKeyListeners()
}

/** A window shown again without focus (uncovered, restored behind another) gets no focus event. */
function invalidateWhenShownUnfocused(): void {
  if (document.visibilityState === 'visible' && !document.hasFocus()) {
    invalidateLocalImageCache()
  }
}

export function disposeLocalImageCacheState(): void {
  if (typeof window !== 'undefined') {
    window.removeEventListener('focus', invalidateLocalImageCache)
    document.removeEventListener('visibilitychange', invalidateWhenShownUnfocused)
  }
  resetLocalImageCacheState()
}

// Every shown image, including one whose read failed, reads again when the window comes back.
// Why both: a test that stubs only `window` leaves no `document` in the shared worker.
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('focus', invalidateLocalImageCache)
  document.addEventListener('visibilitychange', invalidateWhenShownUnfocused)
}

if (import.meta !== undefined && import.meta.hot) {
  import.meta.hot.dispose(disposeLocalImageCacheState)
}
