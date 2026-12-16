import { useEffect, useRef, useState } from 'react'
import {
  formatThumbnailGeometryKey,
  resolveNativeChatTileGeometry,
  type ThumbnailGeometry
} from './native-chat-image-thumbnail-codec'
import {
  generateThumbnailWithSlot,
  prepareCompactThumbnailCacheKey,
  type ThumbnailJobResult
} from './native-chat-image-thumbnail-queue'

export { resolveNativeChatTileGeometry }

const MAX_THUMBNAIL_CACHE_ENTRIES = 128
const MAX_THUMBNAIL_CACHE_BYTES = 16 * 1024 * 1024

type ThumbnailCacheEntry = {
  key: string
  url: string | null
  byteSize: number
  blocked: boolean
  ephemeralNegative: boolean
  refs: number
}

type InFlightJob = {
  key: string
  source: string
  waiters: number
  revokedUnclaimed: boolean
  abortController: AbortController
  promise: Promise<ThumbnailJobResult>
}

const thumbnailCache = new Map<string, ThumbnailCacheEntry>()
const inFlightJobs = new Map<string, InFlightJob>()
let cachedBytes = 0

// Bypass thumbnail queueing up front for inline GIF/SVG/APNG/AVIF data URLs so they render immediately.
const SUPPORTED_STATIC_DATA_URL_PREFIX = /^data:image\/(?:jpeg|jpg|png|webp|bmp)(?:[;,]|$)/i

function canGenerateThumbnail(src: string | undefined): src is string {
  return Boolean(
    src &&
    (/^blob:/i.test(src) || SUPPORTED_STATIC_DATA_URL_PREFIX.test(src)) &&
    typeof createImageBitmap === 'function' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function' &&
    (typeof OffscreenCanvas !== 'undefined' || typeof document !== 'undefined')
  )
}

function deleteCacheEntry(entry: ThumbnailCacheEntry): void {
  if (thumbnailCache.get(entry.key) === entry) {
    thumbnailCache.delete(entry.key)
    cachedBytes = Math.max(0, cachedBytes - entry.byteSize)
  }
  if (entry.url) {
    URL.revokeObjectURL(entry.url)
  }
}

function evictUnusedThumbnails(): void {
  for (const entry of thumbnailCache.values()) {
    if (
      thumbnailCache.size <= MAX_THUMBNAIL_CACHE_ENTRIES &&
      cachedBytes <= MAX_THUMBNAIL_CACHE_BYTES
    ) {
      break
    }
    if (entry.refs === 0) {
      deleteCacheEntry(entry)
    }
  }
}

function retainEntry(entry: ThumbnailCacheEntry): () => void {
  entry.refs += 1
  thumbnailCache.delete(entry.key)
  thumbnailCache.set(entry.key, entry)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    entry.refs = Math.max(0, entry.refs - 1)
    if (entry.refs === 0) {
      if (entry.url === null && entry.ephemeralNegative) {
        deleteCacheEntry(entry)
      } else {
        evictUnusedThumbnails()
      }
    }
  }
}

function startOrJoinJob(key: string, src: string, geometry: ThumbnailGeometry): InFlightJob {
  const existing = inFlightJobs.get(key)
  if (existing && existing.source === src) {
    existing.waiters += 1
    return existing
  }
  const abortController = new AbortController()
  // Register the first waiter BEFORE launching generateThumbnail so admission sees active demand.
  const created: InFlightJob = {
    key,
    source: src,
    waiters: 1,
    revokedUnclaimed: false,
    abortController,
    promise: Promise.resolve({ url: null, byteSize: 0, blocked: false })
  }
  created.promise = generateThumbnailWithSlot(src, geometry, abortController.signal).finally(() => {
    if (inFlightJobs.get(key) === created) {
      inFlightJobs.delete(key)
    }
  })
  inFlightJobs.set(key, created)
  return created
}

function handleWaiterSettlement(
  key: string,
  src: string,
  activeJob: InFlightJob,
  result: ThumbnailJobResult,
  stillWanted: boolean
): { url: string | null; blocked: boolean; release: () => void } {
  if (!stillWanted) {
    if (
      result.url &&
      !thumbnailCache.has(key) &&
      activeJob.waiters === 0 &&
      !activeJob.revokedUnclaimed
    ) {
      activeJob.revokedUnclaimed = true
      URL.revokeObjectURL(result.url)
    }
    return { url: null, blocked: false, release: () => {} }
  }
  const cached = thumbnailCache.get(key)
  if (cached) {
    if (result.url && result.url !== cached.url) {
      URL.revokeObjectURL(result.url)
    }
    return { url: cached.url, blocked: cached.blocked, release: retainEntry(cached) }
  }
  const entry: ThumbnailCacheEntry = {
    key,
    url: result.url,
    byteSize: result.byteSize,
    blocked: result.blocked,
    ephemeralNegative: /^data:/i.test(src),
    refs: 0
  }
  thumbnailCache.set(key, entry)
  cachedBytes += entry.byteSize
  const release = retainEntry(entry)
  evictUnusedThumbnails()
  return { url: entry.url, blocked: entry.blocked, release }
}

export function acquireNativeChatImageThumbnail(
  src: string,
  geometry: ThumbnailGeometry
): {
  promise: Promise<{ url: string | null; blocked: boolean; release: () => void }>
  cancelWait: () => void
} {
  if (!/^blob:/i.test(src) && !SUPPORTED_STATIC_DATA_URL_PREFIX.test(src)) {
    return {
      promise: Promise.resolve({ url: null, blocked: false, release: () => {} }),
      cancelWait: () => {}
    }
  }
  const keyAbortController = new AbortController()
  let cancelJobWait = (): void => {
    keyAbortController.abort()
  }
  const promise = prepareCompactThumbnailCacheKey(src, geometry, keyAbortController.signal).then(
    (key) => {
      if (keyAbortController.signal.aborted || !key) {
        return { url: null, blocked: false, release: () => {} }
      }
      const existing = thumbnailCache.get(key)
      if (existing) {
        return { url: existing.url, blocked: existing.blocked, release: retainEntry(existing) }
      }
      const activeJob = startOrJoinJob(key, src, geometry)
      let waited = true
      cancelJobWait = (): void => {
        if (!waited) {
          return
        }
        waited = false
        activeJob.waiters = Math.max(0, activeJob.waiters - 1)
        if (activeJob.waiters === 0) {
          if (inFlightJobs.get(activeJob.key) === activeJob) {
            inFlightJobs.delete(activeJob.key)
          }
          activeJob.abortController.abort()
        }
      }
      return activeJob.promise.then((result) => {
        const stillWanted = waited
        if (waited) {
          waited = false
          activeJob.waiters = Math.max(0, activeJob.waiters - 1)
        }
        return handleWaiterSettlement(key, src, activeJob, result, stillWanted)
      })
    }
  )
  return { promise, cancelWait: () => cancelJobWait() }
}

/** Downscale local/data tile images off-thread to Retina-sized WebP blobs so Skia never caches 4K tiles. */
export function useNativeChatImageThumbnail(
  src: string | undefined,
  active: boolean,
  geometry: ThumbnailGeometry
): { src: string | undefined; isThumbnail: boolean; blocked: boolean } {
  const eligible = active && canGenerateThumbnail(src)
  const geometryKey = formatThumbnailGeometryKey(geometry)
  const activeHandleRef = useRef<{
    src: string
    geometryKey: string
    release: () => void
  } | null>(null)
  const [retained, setRetained] = useState<{
    src: string
    geometryKey: string
    url: string | null
    blocked: boolean
  } | null>(null)
  const { targetWidth, targetHeight, crop } = geometry

  // Clear state only when deactivated or source changes; keep prior same-source thumbnail while resizing.
  if (retained !== null && (!eligible || retained.src !== src)) {
    setRetained(null)
  }

  useEffect(() => {
    return () => {
      const current = activeHandleRef.current
      activeHandleRef.current = null
      current?.release()
    }
  }, [eligible, src])

  useEffect(() => {
    if (!eligible) {
      return
    }
    if (
      activeHandleRef.current?.src === src &&
      activeHandleRef.current.geometryKey === geometryKey
    ) {
      return
    }
    let cancelled = false
    const request = acquireNativeChatImageThumbnail(src, { targetWidth, targetHeight, crop })
    void request.promise.then((handle) => {
      if (cancelled) {
        handle.release()
        return
      }
      const previous = activeHandleRef.current
      activeHandleRef.current = { src, geometryKey, release: handle.release }
      setRetained({ src, geometryKey, url: handle.url, blocked: handle.blocked })
      previous?.release()
    })
    return () => {
      cancelled = true
      request.cancelWait()
    }
  }, [crop, eligible, geometryKey, src, targetHeight, targetWidth])

  if (!eligible) {
    return { src, isThumbnail: false, blocked: false }
  }
  if (retained?.src === src) {
    if (retained.blocked) {
      return { src: undefined, isThumbnail: false, blocked: true }
    }
    return { src: retained.url ?? src, isThumbnail: retained.url !== null, blocked: false }
  }
  return { src: undefined, isThumbnail: false, blocked: false }
}
