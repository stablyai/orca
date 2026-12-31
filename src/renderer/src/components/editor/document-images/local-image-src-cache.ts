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
  hasLocalImageCacheKeyListeners,
  listLocalImageCacheKeysWithListeners,
  notifyLocalImageCacheKeyListeners as notifyKeyListeners,
  noteLocalImageReadContact,
  notifyLocalImageCacheKeysListeners as notifyKeysListeners,
  requestLocalImageRetry,
  wasLocalImageReadOnThisContact
} from './local-image-cache-key-listeners'
import { evictForLocalImageAdmission } from './local-image-cache-eviction'
import { isCommittedAgentSessionAttachmentPath } from '#shared/agent-session/agent-session-attachments'
import {
  ORCA_WORKTREE_FILE_CHANGE_EVENT,
  type WorktreeFileChangeEventDetail
} from '@/runtime/files/watching/worktree-file-change-event'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  isLocalImageCacheKeyOnChangedHost,
  localImageCacheKeyMatchesPath
} from './local-image-src-path'
import { filePreviewForPath } from '#shared/file-preview/file-preview-kind'
import {
  createNormalizedPathInsideOrEqualMatcher,
  normalizeRuntimePathForComparison
} from '#shared/file-access/cross-platform-path'

export { isPendingLocalImageRevocation } from './local-image-blob-revocation'
export {
  getLocalImageRetryRevision,
  subscribeToLocalImageCacheKey
} from './local-image-cache-key-listeners'

const BLOB_URL_CACHE_MAX_SIZE = 32
// Reusable unpinned cache ceiling; active pinned views share a higher cap so visible images and 50 MiB attachments still display.
const BLOB_URL_CACHE_MAX_BYTES = 12 * 1024 * 1024
const BLOB_URL_CACHE_PINNED_MAX_BYTES = 128 * 1024 * 1024
const IDLE_UNPINNED_BLOB_TTL_MS = 2 * 60_000

export const blobUrlCache = new Map<string, string>()
const blobUrlCacheBytes = new Map<string, number>()
const unpinnedLastUsedAt = new Map<string, number>()
let unpinnedIdleTimer: ReturnType<typeof setTimeout> | null = null
export const inFlightBlobUrlLoads = new Map<string, Promise<string | null>>()
// Files changed since their last read began; a cached URL stays on screen until its reread ends.
const changedImageKeys = new Set<string>()

function clearUnpinnedIdleTimer(): void {
  if (unpinnedIdleTimer !== null) {
    clearTimeout(unpinnedIdleTimer)
    unpinnedIdleTimer = null
  }
}

function sweepIdleUnpinnedBlobs(): void {
  unpinnedIdleTimer = null
  const now = monotonicNow()
  const evictedKeys: string[] = []
  let nextDelayMs: number | undefined
  for (const [key, lastUsedAt] of unpinnedLastUsedAt) {
    if (!blobUrlCache.has(key)) {
      unpinnedLastUsedAt.delete(key)
      continue
    }
    if (isLocalImageInUse(key)) {
      unpinnedLastUsedAt.delete(key)
      continue
    }
    const ageMs = now - lastUsedAt
    if (ageMs >= IDLE_UNPINNED_BLOB_TTL_MS) {
      unpinnedLastUsedAt.delete(key)
      evictLocalImageCacheKey(blobUrlCache, blobUrlCacheBytes, key, evictedKeys)
    } else {
      const remaining = Math.max(1_000, IDLE_UNPINNED_BLOB_TTL_MS - ageMs)
      nextDelayMs = nextDelayMs === undefined ? remaining : Math.min(nextDelayMs, remaining)
    }
  }
  if (evictedKeys.length > 0) {
    notifyKeysListeners(evictedKeys)
  }
  if (nextDelayMs !== undefined) {
    unpinnedIdleTimer = setTimeout(sweepIdleUnpinnedBlobs, nextDelayMs)
  }
}

function markUnpinnedLastUsed(key: string): void {
  if (!blobUrlCache.has(key) || isLocalImageInUse(key)) {
    unpinnedLastUsedAt.delete(key)
    return
  }
  unpinnedLastUsedAt.delete(key)
  unpinnedLastUsedAt.set(key, monotonicNow())
  if (unpinnedIdleTimer === null) {
    unpinnedIdleTimer = setTimeout(sweepIdleUnpinnedBlobs, IDLE_UNPINNED_BLOB_TTL_MS)
  }
}

const retryOnFailure = new Set<string>()

function retryFailedChatImages(event: Event): void {
  if (event instanceof CustomEvent && typeof event.detail === 'string') {
    rereadChangedImages(new Set(listLocalImageCacheKeysWithListeners()), event.detail)
  }
}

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
  markUnpinnedLastUsed(key)
  notifyKeysListeners(evictedKeys)
  notifyKeyListeners(key)
  return true
}

export function getLocalImageCacheGeneration(): number {
  return cacheGeneration
}

/** The cached URL, unless its file is due a reread: that read's result must be awaited instead. */
export function getCurrentLocalImageUrl(key: string): string | undefined {
  return changedImageKeys.has(key) || inFlightBlobUrlLoads.has(key)
    ? undefined
    : blobUrlCache.get(key)
}

/** Changes from here on need another read. */
export function beginLocalImageRead(key: string): void {
  noteLocalImageReadContact(key)
  changedImageKeys.delete(key)
  retryOnFailure.delete(key)
}

/** However often the file changed during this read, it is read once more. */
export function finishLocalImageRead(key: string, url: string | null): void {
  inFlightBlobUrlLoads.delete(key)
  const failed = retryOnFailure.delete(key) && !url && !blobUrlCache.has(key)
  if (changedImageKeys.has(key) || (failed && hasLocalImageCacheKeyListeners(key))) {
    rereadChangedImages(new Set([key]))
  } else if (url === null && blobUrlCache.has(key) && !isImmutableLocalImageCacheKey(key)) {
    evictLocalImageCacheKey(blobUrlCache, blobUrlCacheBytes, key, [])
    notifyKeyListeners(key)
  }
}

export function touchLocalImageCache(key: string): void {
  clearLocalImageGrace(key)
  const url = blobUrlCache.get(key)
  if (url !== undefined) {
    blobUrlCache.delete(key)
    blobUrlCache.set(key, url)
    markUnpinnedLastUsed(key)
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
  markUnpinnedLastUsed(key)
}

export function subscribeToLocalImageCacheInvalidation(listener: () => void): () => void {
  cacheListeners.add(listener)
  return () => cacheListeners.delete(listener)
}

/** Committed chat attachments never change, so a re-read on focus would only download them again. */
function isImmutableLocalImageCacheKey(key: string): boolean {
  return isCommittedAgentSessionAttachmentPath(localImageCacheKeyPath(key))
}

function localImageCacheKeyPath(key: string): string {
  return key.slice(key.lastIndexOf('\0') + 1)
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

/** Drops cached images and running reads, keeping dropped URLs displayable for the grace period. */
function dropLocalImages(shouldDrop: (key: string) => boolean, keepFirstReads = false): string[] {
  // A read of an image with nothing cached is its first: restarting it only wastes what arrived.
  const kept = new Set(
    keepFirstReads ? [...inFlightBlobUrlLoads.keys()].filter((key) => !blobUrlCache.has(key)) : []
  )
  const staleEntries: [string, string, number][] = []
  for (const [key, url] of blobUrlCache) {
    if (shouldDrop(key)) {
      staleEntries.push([key, url, blobUrlCacheBytes.get(key) ?? 0])
      blobUrlCache.delete(key)
      blobUrlCacheBytes.delete(key)
      clearLocalImageGrace(key)
    }
  }
  for (const key of inFlightBlobUrlLoads.keys()) {
    if (shouldDrop(key) && !kept.has(key)) {
      inFlightBlobUrlLoads.delete(key)
      retryOnFailure.delete(key)
    }
  }
  for (const key of changedImageKeys) {
    if (shouldDrop(key) && !kept.has(key)) {
      changedImageKeys.delete(key)
    }
  }
  if (staleEntries.length > 0) {
    scheduleBlobUrlRevocation(staleEntries)
  }
  return staleEntries.map(([key]) => key)
}

export function invalidateLocalImageCache(keepFirstReads = false): void {
  const staleKeys = dropLocalImages((key) => !isImmutableLocalImageCacheKey(key), keepFirstReads)
  cacheGeneration += 1
  for (const listener of cacheListeners) {
    listener()
  }
  notifyKeysListeners(staleKeys)
}

const refreshLocalImagesOnFocus = (): void => invalidateLocalImageCache(true)

/** An export pins the image it is reading without listening to it. */
export function isLocalImageInUse(key: string): boolean {
  return hasLocalImageCacheKeyListeners(key) || isLocalImageCacheKeyPinned(key)
}

/** One read at a time per image: a running read is followed by the next one when it ends. */
function rereadChangedImages(keys: Set<string>, recoveredHost?: string): void {
  if (recoveredHost === undefined) {
    dropLocalImages((key) => keys.has(key) && !isLocalImageInUse(key))
  }
  for (const key of keys) {
    const parts = key.split('\0')
    if (parts[1] && Number(parts[1]) !== getRuntimeEnvironmentRevision(parts[0])) {
      continue
    }
    if (recoveredHost !== undefined) {
      const access = parts.length === 6 ? parts[3] : parts[9]
      if (parts[0] !== recoveredHost || access !== 'chat-image' || blobUrlCache.has(key)) {
        continue
      }
      if (inFlightBlobUrlLoads.has(key)) {
        retryOnFailure.add(key)
        continue
      }
    }
    if (isLocalImageInUse(key)) {
      changedImageKeys.add(key)
      // A hidden window reads nothing: `refreshWhenShown` picks these up.
      if (!inFlightBlobUrlLoads.has(key) && document.visibilityState !== 'hidden') {
        requestLocalImageRetry(key)
      }
    }
  }
}

/** Rereads only the matching images: a build writing one image must not wake every other one. */
function invalidateLocalImagesAt(
  change: WorktreeFileChangeEventDetail,
  matchesPath: (normalizedPath: string) => boolean
): void {
  // A failed image is in neither map, only among the listeners.
  const staleKeys = new Set(
    [
      ...blobUrlCache.keys(),
      ...inFlightBlobUrlLoads.keys(),
      ...listLocalImageCacheKeysWithListeners()
    ].filter(
      (key) =>
        isLocalImageCacheKeyOnChangedHost(key, change) &&
        localImageCacheKeyMatchesPath(key, matchesPath) &&
        !isImmutableLocalImageCacheKey(key) &&
        // The reconnect itself already had this one read.
        !(change.payload.hostReturned && wasLocalImageReadOnThisContact(key))
    )
  )
  if (staleKeys.size > 0) {
    rereadChangedImages(staleKeys)
  }
}

export function resetLocalImageCacheState(): void {
  clearUnpinnedIdleTimer()
  unpinnedLastUsedAt.clear()
  revokeAllPendingBlobUrls()
  for (const url of blobUrlCache.values()) {
    URL.revokeObjectURL(url)
  }
  blobUrlCache.clear()
  blobUrlCacheBytes.clear()
  clearLocalImageCachePins()
  inFlightBlobUrlLoads.clear()
  retryOnFailure.clear()
  changedImageKeys.clear()
  cacheGeneration = 0
  cacheListeners.clear()
  clearLocalImageCacheKeyListeners()
}

/** Showing a window need not focus it, and one that kept focus while hidden gets no focus event. */
function refreshWhenShown(): void {
  if (document.visibilityState !== 'visible') {
    return
  }
  if (document.hasFocus()) {
    rereadChangedImages(new Set(changedImageKeys))
  } else {
    refreshLocalImagesOnFocus()
  }
}

function handleWorktreeFileChange({
  detail
}: WindowEventMap[typeof ORCA_WORKTREE_FILE_CHANGE_EVENT]): void {
  const { payload } = detail
  // This repeats every few seconds while the watch is down, so it would poll with full image reads.
  if (payload.watchStillDown) {
    return
  }
  // A bare overflow names no file, and a Windows host sends one for every change: rereading on it would poll.
  if (payload.resync) {
    invalidateLocalImagesAt(detail, createNormalizedPathInsideOrEqualMatcher(payload.worktreePath))
    return
  }
  const changedImages = new Set<string>()
  for (const { absolutePath, oldAbsolutePath } of payload.events) {
    for (const path of [absolutePath, oldAbsolutePath]) {
      if (path && filePreviewForPath(path)?.kind === 'image') {
        changedImages.add(normalizeRuntimePathForComparison(path))
      }
    }
  }
  if (changedImages.size > 0) {
    invalidateLocalImagesAt(detail, (path) => changedImages.has(path))
  }
}

function disposeLocalImageCacheState(): void {
  if (typeof window !== 'undefined') {
    window.removeEventListener('orca:chat-host-recovered', retryFailedChatImages)
    window.removeEventListener('focus', refreshLocalImagesOnFocus)
    window.removeEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handleWorktreeFileChange)
    document.removeEventListener('visibilitychange', refreshWhenShown)
  }
  resetLocalImageCacheState()
}

// Every shown image, including one whose read failed, reads again when the window comes back.
// Why both: a test that stubs only `window` leaves no `document` in the shared worker.
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('orca:chat-host-recovered', retryFailedChatImages)
  window.addEventListener('focus', refreshLocalImagesOnFocus)
  window.addEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handleWorktreeFileChange)
  document.addEventListener('visibilitychange', refreshWhenShown)
}

if (import.meta !== undefined && import.meta.hot) {
  import.meta.hot.dispose(disposeLocalImageCacheState)
}
