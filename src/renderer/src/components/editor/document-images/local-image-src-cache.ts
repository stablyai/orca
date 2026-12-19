import {
  clearLocalImageCachePins,
  clearLocalImageGrace,
  evictLocalImageCacheKey,
  isLocalImageCacheKeyPinned,
  measureLocalImageCacheUsage,
  protectLocalImageGrace,
  pruneLocalImageCacheEntries,
  releaseLocalImageCachePin,
  scheduleLocalImageGracePrune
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
import { evictForLocalImageAdmission } from './local-image-cache-eviction'
import { isCommittedAgentSessionAttachmentPath } from '../../../../../shared/agent-session/agent-session-attachments'
import { ORCA_WORKTREE_FILE_CHANGE_EVENT } from '@/runtime/files/watching/worktree-file-change-event'
import { filePreviewForPath } from '../../../../../shared/file-preview/file-preview-kind'
import {
  isCaseInsensitiveRuntimeRoot,
  normalizeRuntimePathSeparators
} from '../../../../../shared/file-access/cross-platform-path'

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
  const evictedKeys: string[] = []
  const pinned = isLocalImageCacheKeyPinned(key)
  // Large uploads (up to 50 MiB) are seeded just before mounting; protect each until its grace deadline or first pin.
  const oversizedUnpinned = !pinned && byteLength > BLOB_URL_CACHE_MAX_BYTES
  const previousUrl = blobUrlCache.get(key)
  const admitted = evictForLocalImageAdmission({
    cache: blobUrlCache,
    bytesByKey: blobUrlCacheBytes,
    key,
    byteLength,
    pinned,
    oversizedUnpinned,
    now,
    maxUnpinnedEntries: BLOB_URL_CACHE_MAX_SIZE,
    maxUnpinnedBytes: BLOB_URL_CACHE_MAX_BYTES,
    maxPinnedBytes: BLOB_URL_CACHE_PINNED_MAX_BYTES,
    evictedKeys
  })
  if (!admitted) {
    retireLocalImageUrl(url)
    scheduleLocalImageGracePrune(now, blobUrlCache, pruneImageCache)
    notifyKeysListeners(evictedKeys)
    return false
  }
  if (previousUrl !== undefined && previousUrl !== url) {
    retireLocalImageUrl(previousUrl)
  }
  blobUrlCacheBytes.delete(key)
  blobUrlCacheBytes.set(key, byteLength)
  blobUrlCache.delete(key)
  blobUrlCache.set(key, url)
  if (oversizedUnpinned) {
    protectLocalImageGrace(
      key,
      now + BLOB_URL_REVOCATION_GRACE_MS,
      now,
      blobUrlCache,
      pruneImageCache
    )
  } else {
    clearLocalImageGrace(key)
    scheduleLocalImageGracePrune(now, blobUrlCache, pruneImageCache)
  }
  notifyKeysListeners(evictedKeys)
  notifyKeyListeners(key)
  return true
}

export function getLocalImageCacheGeneration(): number {
  return cacheGeneration
}

export function touchLocalImageCache(key: string): void {
  clearLocalImageGrace(key)
  const url = blobUrlCache.get(key)
  if (url !== undefined) {
    blobUrlCache.delete(key)
    blobUrlCache.set(key, url)
  }
}

export function unpinLocalImageCache(key: string): void {
  releaseLocalImageCachePin(
    key,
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

function matchesCacheKeyPath(key: string, targetPath: string): boolean {
  if (key === targetPath || key.endsWith(`\0${targetPath}`)) {
    return true
  }
  const normalizedTarget = normalizeRuntimePathSeparators(targetPath)
  const lastIndex = key.lastIndexOf('\0')
  const keyPath = lastIndex === -1 ? key : key.slice(lastIndex + 1)
  const normalizedKey = normalizeRuntimePathSeparators(keyPath)
  if (normalizedKey === normalizedTarget) {
    return true
  }
  return (
    isCaseInsensitiveRuntimeRoot(targetPath) &&
    normalizedKey.toLowerCase() === normalizedTarget.toLowerCase()
  )
}

function isImageFilePath(filePath: string): boolean {
  return filePreviewForPath(filePath)?.kind === 'image'
}

export function invalidateLocalImageCache(targetPath?: string): void {
  const staleEntries: [string, string, number][] = []
  const shouldInvalidate = (key: string): boolean =>
    !isImmutableLocalImageCacheKey(key) &&
    (targetPath === undefined || matchesCacheKeyPath(key, targetPath))
  for (const [key, url] of blobUrlCache) {
    if (shouldInvalidate(key)) {
      staleEntries.push([key, url, blobUrlCacheBytes.get(key) ?? 0])
      blobUrlCache.delete(key)
      blobUrlCacheBytes.delete(key)
      clearLocalImageGrace(key)
    }
  }
  // Generation bump below rejects every pending load; drop all non-immutable entries so re-runs start fresh reads.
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

function handleWorktreeFileChange(
  event: WindowEventMap[typeof ORCA_WORKTREE_FILE_CHANGE_EVENT]
): void {
  const { payload } = event.detail
  if (payload.resync) {
    invalidateLocalImageCache()
    return
  }
  for (const fsEvent of payload.events) {
    if (fsEvent.kind === 'overflow') {
      invalidateLocalImageCache()
      return
    }
    if (isImageFilePath(fsEvent.absolutePath)) {
      invalidateLocalImageCache(fsEvent.absolutePath)
    }
    if (fsEvent.oldAbsolutePath && isImageFilePath(fsEvent.oldAbsolutePath)) {
      invalidateLocalImageCache(fsEvent.oldAbsolutePath)
    }
  }
}

function onWindowFocus(): void {
  invalidateLocalImageCache()
}

export function disposeLocalImageCacheState(): void {
  if (typeof window !== 'undefined') {
    window.removeEventListener('focus', onWindowFocus)
    window.removeEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handleWorktreeFileChange)
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', invalidateWhenShownUnfocused)
  }
  resetLocalImageCacheState()
}

// Every shown image, including one whose read failed, reads again when the window comes back.
// Why both: a test that stubs only `window` leaves no `document` in the shared worker.
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('focus', onWindowFocus)
  document.addEventListener('visibilitychange', invalidateWhenShownUnfocused)
  window.addEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handleWorktreeFileChange)
}

if (import.meta !== undefined && import.meta.hot) {
  import.meta.hot.dispose(disposeLocalImageCacheState)
}
