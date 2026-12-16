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
import { isCommittedAgentSessionAttachmentPath } from '../../../../../shared/agent-session/agent-session-attachments'

const BLOB_URL_CACHE_MAX_SIZE = 48
// Reusable unpinned cache ceiling; active pinned views share a higher cap so visible images and 50 MiB attachments still display.
const BLOB_URL_CACHE_MAX_BYTES = 32 * 1024 * 1024
const BLOB_URL_CACHE_PINNED_MAX_BYTES = 128 * 1024 * 1024

export const blobUrlCache = new Map<string, string>()
const blobUrlCacheBytes = new Map<string, number>()
export const inFlightBlobUrlLoads = new Map<string, Promise<string | null>>()

const BLOB_URL_REVOCATION_GRACE_MS = 30_000

let cacheGeneration = 0
const cacheListeners = new Set<() => void>()
const keyListeners = new Map<string, Set<() => void>>()
const pendingBlobUrlRevocations = new Map<string, { key: string; revokeAt: number }>()
let pendingBlobUrlRevocationTimer: ReturnType<typeof setTimeout> | null = null

function monotonicNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

function notifyKeyListeners(key: string): void {
  const listeners = keyListeners.get(key)
  if (!listeners) {
    return
  }
  for (const listener of listeners) {
    listener()
  }
}

function notifyKeysListeners(keys: Iterable<string>): void {
  for (const key of keys) {
    notifyKeyListeners(key)
  }
}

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
  if (evictedKeys.length > 0) {
    notifyKeysListeners(evictedKeys)
  }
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
    URL.revokeObjectURL(url)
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
      URL.revokeObjectURL(url)
      if (evictedKeys.length > 0) {
        notifyKeysListeners(evictedKeys)
      }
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
    URL.revokeObjectURL(previousUrl)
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
  if (evictedKeys.length > 0) {
    notifyKeysListeners(evictedKeys)
  }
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

/** Notifies only subscribers of `key` on insertion, eviction, invalidation, or grace-window expiry. */
export function subscribeToLocalImageCacheKey(key: string, listener: () => void): () => void {
  let listeners = keyListeners.get(key)
  if (!listeners) {
    listeners = new Set()
    keyListeners.set(key, listeners)
  }
  listeners.add(listener)
  return () => {
    const current = keyListeners.get(key)
    if (!current) {
      return
    }
    current.delete(listener)
    if (current.size === 0) {
      keyListeners.delete(key)
    }
  }
}

function revokePendingBlobUrls(forceAll = false): void {
  pendingBlobUrlRevocationTimer = null
  const now = monotonicNow()
  let nextRevokeAt = Number.POSITIVE_INFINITY
  const revokedKeys: string[] = []
  for (const [url, entry] of pendingBlobUrlRevocations) {
    if (forceAll || entry.revokeAt <= now) {
      pendingBlobUrlRevocations.delete(url)
      URL.revokeObjectURL(url)
      revokedKeys.push(entry.key)
    } else if (entry.revokeAt < nextRevokeAt) {
      nextRevokeAt = entry.revokeAt
    }
  }
  if (!forceAll && nextRevokeAt < Number.POSITIVE_INFINITY) {
    pendingBlobUrlRevocationTimer = setTimeout(
      () => revokePendingBlobUrls(false),
      Math.max(1, nextRevokeAt - now)
    )
  }
  if (!forceAll && revokedKeys.length > 0) {
    notifyKeysListeners(revokedKeys)
  }
}

function scheduleBlobUrlRevocation(entries: [string, string][]): void {
  const revokeAt = monotonicNow() + BLOB_URL_REVOCATION_GRACE_MS
  for (const [key, url] of entries) {
    pendingBlobUrlRevocations.set(url, { key, revokeAt })
  }
  if (pendingBlobUrlRevocationTimer !== null || pendingBlobUrlRevocations.size === 0) {
    return
  }
  pendingBlobUrlRevocationTimer = setTimeout(
    () => revokePendingBlobUrls(false),
    BLOB_URL_REVOCATION_GRACE_MS
  )
}

/** True while an invalidated blob URL is still inside its revocation grace window and safe to display. */
export function isPendingLocalImageRevocation(url: string): boolean {
  return pendingBlobUrlRevocations.has(url)
}

/** Committed chat attachments never change, so a re-read on focus would only download them again. */
export function isImmutableLocalImageCacheKey(key: string): boolean {
  return isCommittedAgentSessionAttachmentPath(key.slice(key.lastIndexOf('\0') + 1))
}

export function invalidateLocalImageCache(): void {
  const staleEntries: [string, string][] = []
  for (const [key, url] of blobUrlCache) {
    if (!isImmutableLocalImageCacheKey(key)) {
      staleEntries.push([key, url])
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
  if (pendingBlobUrlRevocationTimer !== null) {
    clearTimeout(pendingBlobUrlRevocationTimer)
    pendingBlobUrlRevocationTimer = null
  }
  revokePendingBlobUrls(true)
  for (const url of blobUrlCache.values()) {
    URL.revokeObjectURL(url)
  }
  blobUrlCache.clear()
  blobUrlCacheBytes.clear()
  clearLocalImageCachePins()
  inFlightBlobUrlLoads.clear()
  cacheGeneration = 0
  pendingBlobUrlRevocations.clear()
  cacheListeners.clear()
  keyListeners.clear()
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
