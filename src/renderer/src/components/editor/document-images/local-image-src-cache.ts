import {
  clearLocalImageCachePins,
  isLocalImageCacheKeyPinned,
  prunePinnedLocalImageCache,
  unpinLocalImageCacheKey
} from './local-image-cache-pinning'
import { isCommittedAgentSessionAttachmentPath } from '../../../../../shared/agent-session/agent-session-attachments'
import { ORCA_WORKTREE_FILE_CHANGE_EVENT } from '@/runtime/files/watching/worktree-file-change-event'
import { IMAGE_AND_PDF_PREVIEW_MIME_TYPES } from '../../../../../shared/file-preview/file-preview-kind'

const BLOB_URL_CACHE_MAX_SIZE = 100
// Bound retained encoded image payload separately from the reusable entry target.
const BLOB_URL_CACHE_MAX_BYTES = 128 * 1024 * 1024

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
  const evictedKeys: string[] = []
  prunePinnedLocalImageCache(blobUrlCache, BLOB_URL_CACHE_MAX_SIZE, (url) => {
    URL.revokeObjectURL(url)
  })
  for (const key of blobUrlCacheBytes.keys()) {
    if (!blobUrlCache.has(key)) {
      blobUrlCacheBytes.delete(key)
      evictedKeys.push(key)
    }
  }
  let retainedBytes = 0
  for (const byteLength of blobUrlCacheBytes.values()) {
    retainedBytes += byteLength
  }
  while (retainedBytes > BLOB_URL_CACHE_MAX_BYTES) {
    const key = Array.from(blobUrlCache.keys()).find(
      (candidate) => !isLocalImageCacheKeyPinned(candidate)
    )
    if (key === undefined) {
      break
    }
    const url = blobUrlCache.get(key)
    blobUrlCache.delete(key)
    retainedBytes -= blobUrlCacheBytes.get(key) ?? 0
    blobUrlCacheBytes.delete(key)
    evictedKeys.push(key)
    if (url) {
      URL.revokeObjectURL(url)
    }
  }
  if (evictedKeys.length > 0) {
    notifyKeysListeners(evictedKeys)
  }
}

/** Whether `cacheLocalImageBlob` would admit this many bytes now, evicting every unpinned entry if it
 *  had to: lets a reader refuse a photo-sized payload before spending time decoding it. */
export function localImageBlobFits(key: string, byteLength: number): boolean {
  if (byteLength > BLOB_URL_CACHE_MAX_BYTES) {
    return false
  }
  let pinnedBytes = 0
  let pinnedEntries = 0
  for (const candidate of blobUrlCache.keys()) {
    if (candidate !== key && isLocalImageCacheKeyPinned(candidate)) {
      pinnedBytes += blobUrlCacheBytes.get(candidate) ?? 0
      pinnedEntries += 1
    }
  }
  return (
    pinnedBytes + byteLength <= BLOB_URL_CACHE_MAX_BYTES &&
    (pinnedEntries + 1 <= BLOB_URL_CACHE_MAX_SIZE || isLocalImageCacheKeyPinned(key))
  )
}

export function cacheLocalImageBlob(key: string, url: string, byteLength: number): boolean {
  if (byteLength > BLOB_URL_CACHE_MAX_BYTES) {
    URL.revokeObjectURL(url)
    return false
  }
  const previousUrl = blobUrlCache.get(key)
  const previousBytes = blobUrlCacheBytes.get(key) ?? 0
  let retainedBytes = 0
  for (const bytes of blobUrlCacheBytes.values()) {
    retainedBytes += bytes
  }
  let projectedEntries = blobUrlCache.size + (previousUrl === undefined ? 1 : 0)
  let projectedBytes = retainedBytes - previousBytes + byteLength

  const evictedKeys: string[] = []
  // Active displays share the strict byte budget; the entry target bounds reusable, unleased images.
  while (projectedEntries > BLOB_URL_CACHE_MAX_SIZE || projectedBytes > BLOB_URL_CACHE_MAX_BYTES) {
    const candidate = Array.from(blobUrlCache.keys()).find(
      (candidateKey) => candidateKey !== key && !isLocalImageCacheKeyPinned(candidateKey)
    )
    if (candidate === undefined) {
      if (isLocalImageCacheKeyPinned(key) && projectedBytes <= BLOB_URL_CACHE_MAX_BYTES) {
        break
      }
      URL.revokeObjectURL(url)
      if (evictedKeys.length > 0) {
        notifyKeysListeners(evictedKeys)
      }
      return false
    }
    const candidateUrl = blobUrlCache.get(candidate)
    const candidateBytes = blobUrlCacheBytes.get(candidate) ?? 0
    blobUrlCache.delete(candidate)
    blobUrlCacheBytes.delete(candidate)
    evictedKeys.push(candidate)
    projectedEntries -= 1
    projectedBytes -= candidateBytes
    if (candidateUrl) {
      URL.revokeObjectURL(candidateUrl)
    }
  }
  if (previousUrl !== undefined && previousUrl !== url) {
    URL.revokeObjectURL(previousUrl)
  }
  blobUrlCacheBytes.delete(key)
  blobUrlCacheBytes.set(key, byteLength)
  blobUrlCache.set(key, url)
  if (evictedKeys.length > 0) {
    notifyKeysListeners(evictedKeys)
  }
  notifyKeyListeners(key)
  return true
}

export function getLocalImageCacheGeneration(): number {
  return cacheGeneration
}

export function unpinLocalImageCache(key: string): void {
  unpinLocalImageCacheKey(key)
  pruneImageCache()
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

function matchesCacheKeyPath(key: string, targetPath: string): boolean {
  if (key === targetPath || key.endsWith(`\0${targetPath}`)) {
    return true
  }
  const normalizedTarget = targetPath.replace(/\\/g, '/')
  const lastIndex = key.lastIndexOf('\0')
  const keyPath = lastIndex === -1 ? key : key.slice(lastIndex + 1)
  const normalizedKey = keyPath.replace(/\\/g, '/')
  if (normalizedKey === normalizedTarget) {
    return true
  }
  return (
    /^[A-Za-z]:\//.test(normalizedTarget) &&
    normalizedKey.toLowerCase() === normalizedTarget.toLowerCase()
  )
}

function isImageFilePath(filePath: string): boolean {
  const dotIndex = filePath.lastIndexOf('.')
  if (dotIndex === -1) {
    return false
  }
  const mime = IMAGE_AND_PDF_PREVIEW_MIME_TYPES[filePath.slice(dotIndex).toLowerCase()]
  return mime !== undefined && mime !== 'application/pdf'
}

export function invalidateLocalImageCache(targetPath?: string): void {
  const staleEntries: [string, string][] = []
  const shouldInvalidate = (key: string): boolean =>
    !isImmutableLocalImageCacheKey(key) &&
    (targetPath === undefined || matchesCacheKeyPath(key, targetPath))
  for (const [key, url] of blobUrlCache) {
    if (shouldInvalidate(key)) {
      staleEntries.push([key, url])
      blobUrlCache.delete(key)
      blobUrlCacheBytes.delete(key)
    }
  }
  // The generation bump below rejects every non-immutable in-flight load, not just
  // matching keys. Drop them so listener re-runs start fresh reads instead of
  // reusing promises that are doomed to resolve null (blank unrelated images).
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
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    window.removeEventListener('focus', onWindowFocus)
    document.removeEventListener('visibilitychange', invalidateWhenShownUnfocused)
    window.removeEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handleWorktreeFileChange)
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
