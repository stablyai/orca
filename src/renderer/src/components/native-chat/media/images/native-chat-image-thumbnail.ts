import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { holdLocalImageUrl } from '@/components/editor/document-images/local-image-cache-pinning'
import {
  formatThumbnailGeometryKey,
  resolveNativeChatTileGeometry,
  type ThumbnailGeometry
} from './native-chat-image-thumbnail-codec'
import {
  generateThumbnailWithSlot,
  needsNativeChatImageInspection,
  prepareCompactThumbnailCacheKey,
  type ThumbnailJobResult
} from './native-chat-image-thumbnail-queue'

export { resolveNativeChatTileGeometry }

const MAX_THUMBNAIL_CACHE_ENTRIES = 128
const MAX_THUMBNAIL_CACHE_BYTES = 16 * 1024 * 1024

type ThumbnailHandle = Omit<ThumbnailJobResult, 'byteSize'> & { release: () => void }

type ThumbnailCacheEntry = ThumbnailJobResult & {
  key: string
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

function retainEntry(entry: ThumbnailCacheEntry): ThumbnailHandle {
  entry.refs += 1
  thumbnailCache.delete(entry.key)
  thumbnailCache.set(entry.key, entry)
  let released = false
  const release = (): void => {
    if (released) {
      return
    }
    released = true
    entry.refs = Math.max(0, entry.refs - 1)
    if (entry.refs === 0 && entry.url === null && entry.ephemeralNegative) {
      deleteCacheEntry(entry)
    } else if (entry.refs === 0) {
      evictUnusedThumbnails()
    }
  }
  return {
    url: entry.url,
    blocked: entry.blocked,
    ...(entry.sourceSize ? { sourceSize: entry.sourceSize } : {}),
    release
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
): ThumbnailHandle {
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
    return { url: null, blocked: true, release: () => {} }
  }
  const cached = thumbnailCache.get(key)
  if (cached) {
    if (result.url && result.url !== cached.url) {
      URL.revokeObjectURL(result.url)
    }
    return retainEntry(cached)
  }
  const entry: ThumbnailCacheEntry = {
    key,
    ...result,
    ephemeralNegative: /^data:/i.test(src),
    refs: 0
  }
  thumbnailCache.set(key, entry)
  cachedBytes += entry.byteSize
  const handle = retainEntry(entry)
  evictUnusedThumbnails()
  return handle
}

export function acquireNativeChatImageThumbnail(
  src: string,
  geometry: ThumbnailGeometry
): { promise: Promise<ThumbnailHandle>; cancelWait: () => void } {
  if (!needsNativeChatImageInspection(src)) {
    return {
      promise: Promise.resolve({ url: null, blocked: false, release: () => {} }),
      cancelWait: () => {}
    }
  }
  const keyAbortController = new AbortController()
  const { signal } = keyAbortController
  let cancelJobWait = (): void => keyAbortController.abort()
  const promise = prepareCompactThumbnailCacheKey(src, geometry, signal).then<ThumbnailHandle>(
    (key) => {
      if (signal.aborted) {
        return { url: null, blocked: true, release: () => {} }
      }
      if (!key) {
        // Insecure LAN origins lack Web Crypto. Never retain a data URL as a cache key.
        return generateThumbnailWithSlot(src, null, signal).then(({ blocked }) => ({
          url: null,
          blocked,
          release: () => {}
        }))
      }
      const existing = thumbnailCache.get(key)
      if (existing) {
        return retainEntry(existing)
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

type ThumbnailSize = { width: number; height: number }

/** Keeps contain-thumbnail display dimensions tied to the original image instead of DPR-scaled pixels. */
export function containThumbnailDisplayStyle(
  sourceSize: ThumbnailSize | undefined,
  maxHeightSpacing: number
): { width: string; height: 'auto'; aspectRatio: string } | undefined {
  if (!sourceSize || sourceSize.width <= 0 || sourceSize.height <= 0) {
    return undefined
  }
  const { width, height } = sourceSize
  return {
    width: `min(${width}px, calc(var(--spacing, 0.25rem) * ${(maxHeightSpacing * width) / height}))`,
    height: 'auto',
    aspectRatio: `${width} / ${height}`
  }
}

/** Downscale local/data tile images off-thread to Retina-sized WebP blobs so Skia never caches 4K tiles. */
export function useNativeChatImageThumbnail(
  src: string | undefined,
  active: boolean,
  geometry: ThumbnailGeometry,
  cacheKey: string | null
): { src: string | undefined; previousSrc?: string; blocked: boolean; sourceSize?: ThumbnailSize } {
  const identity = cacheKey ?? src
  const geometryKey = formatThumbnailGeometryKey(geometry)
  const activeHandleRef = useRef<{ src: string; geometryKey: string; release: () => void } | null>(
    null
  )
  const [retained, setRetained] = useState<
    (ThumbnailHandle & { src: string; identity: string }) | null
  >(null)
  const { targetWidth, targetHeight, crop } = geometry

  const original = retained && !retained.blocked && !retained.url ? retained.src : undefined
  const refreshing =
    !src && retained !== null && retained.identity === cacheKey && !retained.blocked
  const eligible = active && (needsNativeChatImageInspection(src) || refreshing)
  // A reread changes the blob URL, but the tile still owns its last thumbnail until the swap.
  if (retained !== null && (!eligible || retained.identity !== identity)) {
    setRetained(null)
  }

  useLayoutEffect(
    () => (original?.startsWith('blob:') ? holdLocalImageUrl(original, 'tile') : undefined),
    [original]
  )

  useEffect(
    () => () => {
      const current = activeHandleRef.current
      activeHandleRef.current = null
      current?.release()
    },
    [eligible, identity]
  )

  useEffect(() => {
    if (!eligible || !src) {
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
      setRetained({ src, identity: cacheKey ?? src, ...handle })
      previous?.release()
    })
    return () => {
      cancelled = true
      request.cancelWait()
    }
  }, [cacheKey, crop, eligible, geometryKey, src, targetHeight, targetWidth])

  if (!eligible) {
    return { src: active ? src : undefined, blocked: false }
  }
  if (!retained) {
    return { src: undefined, blocked: false }
  }
  const isCurrent = retained.src === src
  if (isCurrent && retained.blocked) {
    return { src: undefined, blocked: true }
  }
  if (!isCurrent && (retained.blocked || retained.identity !== identity)) {
    return { src: undefined, blocked: false }
  }
  return {
    src: retained.url ?? (isCurrent ? src : retained.src),
    ...(isCurrent ? {} : { previousSrc: retained.src }),
    blocked: false,
    ...(retained.url && retained.sourceSize ? { sourceSize: retained.sourceSize } : {})
  }
}
