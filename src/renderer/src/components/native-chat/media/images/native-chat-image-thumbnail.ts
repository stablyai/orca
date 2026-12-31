import { useEffect, useLayoutEffect, useRef, useState, type SyntheticEvent } from 'react'
import { holdLocalImageUrl } from '@/components/editor/document-images/local-image-cache-pinning'
import {
  formatThumbnailGeometryKey,
  resolveNativeChatTileGeometry,
  resolveThumbnailImageClassName,
  shouldContainCoverThumbnail,
  type ThumbnailGeometry
} from './native-chat-image-thumbnail-codec'
import {
  generateThumbnailWithSlot,
  needsNativeChatImageInspection,
  prepareCompactThumbnailCacheKey,
  type ThumbnailJobResult
} from './native-chat-image-thumbnail-queue'

export { resolveNativeChatTileGeometry, resolveThumbnailImageClassName }

const MAX_THUMBNAIL_CACHE_ENTRIES = 64
const MAX_THUMBNAIL_CACHE_BYTES = 8 * 1024 * 1024
const IDLE_THUMBNAIL_TTL_MS = 2 * 60_000

type ThumbnailHandle = Omit<ThumbnailJobResult, 'byteSize'> & { release: () => void }

type ThumbnailCacheEntry = ThumbnailJobResult & {
  key: string
  ephemeralNegative: boolean
  refs: number
  idleSince: number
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
let thumbnailIdleTimer: ReturnType<typeof setTimeout> | null = null

function clearThumbnailIdleTimer(): void {
  if (thumbnailIdleTimer !== null) {
    clearTimeout(thumbnailIdleTimer)
    thumbnailIdleTimer = null
  }
}

function sweepIdleThumbnails(): void {
  thumbnailIdleTimer = null
  const now = Date.now()
  let nextDelayMs: number | undefined
  for (const entry of thumbnailCache.values()) {
    if (entry.refs > 0) {
      continue
    }
    const ageMs = now - entry.idleSince
    if (ageMs >= IDLE_THUMBNAIL_TTL_MS) {
      deleteCacheEntry(entry)
    } else {
      const remaining = Math.max(1_000, IDLE_THUMBNAIL_TTL_MS - ageMs)
      nextDelayMs = nextDelayMs === undefined ? remaining : Math.min(nextDelayMs, remaining)
    }
  }
  if (nextDelayMs !== undefined) {
    thumbnailIdleTimer = setTimeout(sweepIdleThumbnails, nextDelayMs)
  }
}

function scheduleThumbnailIdleSweep(): void {
  if (thumbnailIdleTimer !== null || thumbnailCache.size === 0) {
    return
  }
  thumbnailIdleTimer = setTimeout(sweepIdleThumbnails, IDLE_THUMBNAIL_TTL_MS)
}

function deleteCacheEntry(entry: ThumbnailCacheEntry): void {
  if (thumbnailCache.get(entry.key) === entry) {
    thumbnailCache.delete(entry.key)
    cachedBytes = Math.max(0, cachedBytes - entry.byteSize)
    if (thumbnailCache.size === 0) {
      clearThumbnailIdleTimer()
    }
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
    if (entry.refs === 0) {
      if (entry.url === null && entry.ephemeralNegative) {
        deleteCacheEntry(entry)
      } else {
        entry.idleSince = Date.now()
        evictUnusedThumbnails()
        if (thumbnailCache.get(entry.key) === entry) {
          scheduleThumbnailIdleSweep()
        }
      }
    }
  }
  return {
    url: entry.url,
    blocked: entry.blocked,
    contain: entry.contain,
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
    promise: Promise.resolve({ url: null, byteSize: 0, blocked: false, contain: false })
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
    return { url: null, blocked: true, contain: false, release: () => {} }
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
    refs: 0,
    idleSince: Date.now()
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
): {
  promise: Promise<ThumbnailHandle>
  cancelWait: () => void
} {
  if (!needsNativeChatImageInspection(src)) {
    return {
      promise: Promise.resolve({ url: null, blocked: false, contain: false, release: () => {} }),
      cancelWait: () => {}
    }
  }
  const keyAbortController = new AbortController()
  const { signal } = keyAbortController
  let cancelJobWait = (): void => {
    keyAbortController.abort()
  }
  const promise = prepareCompactThumbnailCacheKey(src, geometry, signal).then<ThumbnailHandle>(
    (key) => {
      if (signal.aborted) {
        return { url: null, blocked: true, contain: false, release: () => {} }
      }
      if (!key) {
        // Insecure LAN origins lack Web Crypto. Never retain a data URL as a cache key.
        return generateThumbnailWithSlot(src, null, signal).then(({ blocked }) => ({
          url: null,
          blocked,
          contain: false,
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

/** Downscale local/data tile images off-thread to Retina-sized WebP blobs so Skia never caches 4K tiles. */
export function useNativeChatImageThumbnail(
  src: string | undefined,
  active: boolean,
  geometry: ThumbnailGeometry,
  cacheKey: string | null
): { src: string | undefined; previousSrc?: string; blocked: boolean; contain: boolean } {
  const identity = cacheKey ?? src
  const geometryKey = formatThumbnailGeometryKey(geometry)
  const activeHandleRef = useRef<{
    src: string
    geometryKey: string
    release: () => void
  } | null>(null)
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

  useLayoutEffect(() => {
    if (original?.startsWith('blob:')) {
      return holdLocalImageUrl(original, 'tile')
    }
    return undefined
  }, [original])

  useEffect(() => {
    return () => {
      const current = activeHandleRef.current
      activeHandleRef.current = null
      current?.release()
    }
  }, [eligible, identity])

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
    return { src: active ? src : undefined, blocked: false, contain: false }
  }
  if (retained && retained.src === src) {
    if (retained.blocked) {
      return { src: undefined, blocked: true, contain: false }
    }
    return { src: retained.url ?? src, blocked: false, contain: retained.contain }
  }
  if (retained && !retained.blocked && retained.identity === identity) {
    return {
      src: retained.url ?? retained.src,
      previousSrc: retained.src,
      blocked: false,
      contain: retained.contain
    }
  }
  return { src: undefined, blocked: false, contain: false }
}

/** Tracks natural dimensions after load so SVGs, remote URLs, and pending previews also switch strips to contain. */
export function useContainCoverImage(
  src: string | undefined,
  thumbnailContain: boolean,
  enabled = true,
  targetWidth = 1,
  targetHeight = 1
): {
  contain: boolean
  onLoad: (event: SyntheticEvent<HTMLImageElement>) => void
} {
  const [loaded, setLoaded] = useState<{ src: string; width: number; height: number } | null>(null)
  const contain =
    enabled &&
    (thumbnailContain ||
      (src !== undefined &&
        loaded?.src === src &&
        shouldContainCoverThumbnail(loaded.width, loaded.height, targetWidth, targetHeight)))
  const onLoad = (event: SyntheticEvent<HTMLImageElement>): void => {
    if (!enabled || !src) {
      return
    }
    const { naturalWidth: width, naturalHeight: height } = event.currentTarget
    if (width > 0 && height > 0) {
      setLoaded((prev) =>
        prev && prev.src === src && prev.width === width && prev.height === height
          ? prev
          : { src, width, height }
      )
    }
  }
  return { contain, onLoad }
}
