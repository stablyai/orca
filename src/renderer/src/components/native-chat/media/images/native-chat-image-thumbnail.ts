import { useEffect, useState } from 'react'
import {
  compactThumbnailCacheKey,
  computeThumbnailDrawPlan,
  drawAndEncodeThumbnailPlan,
  isConfirmedStaticRasterBlob,
  resolveNativeChatTileGeometry,
  type ThumbnailGeometry
} from './native-chat-image-thumbnail-codec'

export { resolveNativeChatTileGeometry }

const MAX_THUMBNAIL_CACHE_ENTRIES = 128
const MAX_THUMBNAIL_CACHE_BYTES = 16 * 1024 * 1024
const MAX_CONCURRENT_DECODES = 2

type ThumbnailCacheEntry = {
  key: string
  url: string | null
  byteSize: number
  ephemeralNegative: boolean
  refs: number
}

type InFlightJob = {
  waiters: number
  revokedUnclaimed: boolean
  promise: Promise<{ url: string | null; byteSize: number }>
}

const thumbnailCache = new Map<string, ThumbnailCacheEntry>()
const inFlightJobs = new Map<string, InFlightJob>()
const decodeQueue: (() => void)[] = []
let activeDecodes = 0
let cachedBytes = 0

function acquireDecodeSlot(shouldRun: () => boolean): Promise<boolean> {
  if (!shouldRun()) {
    return Promise.resolve(false)
  }
  if (activeDecodes < MAX_CONCURRENT_DECODES) {
    activeDecodes += 1
    return Promise.resolve(true)
  }
  return new Promise<boolean>((resolve) => {
    decodeQueue.push(() => {
      if (!shouldRun()) {
        resolve(false)
        return
      }
      activeDecodes += 1
      resolve(true)
    })
  })
}

function releaseDecodeSlot(): void {
  activeDecodes = Math.max(0, activeDecodes - 1)
  while (activeDecodes < MAX_CONCURRENT_DECODES && decodeQueue.length > 0) {
    decodeQueue.shift()?.()
  }
}

function canGenerateThumbnail(src: string | undefined): src is string {
  return Boolean(
    src &&
    /^(?:blob|data):/i.test(src) &&
    typeof createImageBitmap === 'function' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function' &&
    (typeof OffscreenCanvas !== 'undefined' || typeof document !== 'undefined')
  )
}

async function generateThumbnail(
  src: string,
  geometry: ThumbnailGeometry,
  hasWaiters: () => boolean
): Promise<{ url: string | null; byteSize: number }> {
  const admitted = await acquireDecodeSlot(hasWaiters)
  if (!admitted) {
    return { url: null, byteSize: 0 }
  }
  let bitmap: ImageBitmap | null = null
  try {
    const response = await fetch(src)
    if (!response.ok || !hasWaiters()) {
      return { url: null, byteSize: 0 }
    }
    const blob = await response.blob()
    if (!hasWaiters() || !(await isConfirmedStaticRasterBlob(blob)) || !hasWaiters()) {
      return { url: null, byteSize: 0 }
    }
    bitmap = await createImageBitmap(blob)
    const plan = computeThumbnailDrawPlan(bitmap.width, bitmap.height, geometry)
    if (!plan || !hasWaiters()) {
      return { url: null, byteSize: 0 }
    }
    const activeBitmap = bitmap
    bitmap = null
    const thumbBlob = await drawAndEncodeThumbnailPlan(activeBitmap, plan)
    if (!thumbBlob || thumbBlob.size === 0 || !hasWaiters()) {
      return { url: null, byteSize: 0 }
    }
    return { url: URL.createObjectURL(thumbBlob), byteSize: thumbBlob.size }
  } catch {
    return { url: null, byteSize: 0 }
  } finally {
    bitmap?.close()
    releaseDecodeSlot()
  }
}

function touchCacheEntry(entry: ThumbnailCacheEntry): void {
  thumbnailCache.delete(entry.key)
  thumbnailCache.set(entry.key, entry)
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
  if (
    thumbnailCache.size <= MAX_THUMBNAIL_CACHE_ENTRIES &&
    cachedBytes <= MAX_THUMBNAIL_CACHE_BYTES
  ) {
    return
  }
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
  touchCacheEntry(entry)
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

function acquireThumbnail(
  src: string,
  geometry: ThumbnailGeometry,
  key: string
): {
  promise: Promise<{ url: string | null; release: () => void }>
  cancelWait: () => void
} {
  const existing = thumbnailCache.get(key)
  if (existing) {
    const release = retainEntry(existing)
    return {
      promise: Promise.resolve({ url: existing.url, release }),
      cancelWait: () => {}
    }
  }
  let job = inFlightJobs.get(key)
  if (!job) {
    const created: InFlightJob = {
      waiters: 0,
      revokedUnclaimed: false,
      promise: Promise.resolve({ url: null, byteSize: 0 })
    }
    created.promise = generateThumbnail(src, geometry, () => created.waiters > 0).finally(() => {
      if (inFlightJobs.get(key) === created) {
        inFlightJobs.delete(key)
      }
    })
    inFlightJobs.set(key, created)
    job = created
  }
  job.waiters += 1
  let waited = true
  const cancelWait = (): void => {
    if (!waited) {
      return
    }
    waited = false
    job.waiters = Math.max(0, job.waiters - 1)
  }
  const promise = job.promise.then((result) => {
    const stillWanted = waited
    cancelWait()
    if (!stillWanted) {
      if (result.url && !thumbnailCache.has(key) && job.waiters === 0 && !job.revokedUnclaimed) {
        job.revokedUnclaimed = true
        URL.revokeObjectURL(result.url)
      }
      return { url: null, release: () => {} }
    }
    const cached = thumbnailCache.get(key)
    if (cached) {
      if (result.url && result.url !== cached.url) {
        URL.revokeObjectURL(result.url)
      }
      return { url: cached.url, release: retainEntry(cached) }
    }
    const entry: ThumbnailCacheEntry = {
      key,
      url: result.url,
      byteSize: result.byteSize,
      ephemeralNegative: /^data:/i.test(src),
      refs: 0
    }
    thumbnailCache.set(key, entry)
    cachedBytes += entry.byteSize
    const release = retainEntry(entry)
    evictUnusedThumbnails()
    return { url: entry.url, release }
  })
  return { promise, cancelWait }
}

/** Downscale local/data tile images off-thread to Retina-sized WebP blobs so Skia never caches 4K tiles. */
export function useNativeChatImageThumbnail(
  src: string | undefined,
  active: boolean,
  geometry: ThumbnailGeometry
): { src: string | undefined; isThumbnail: boolean } {
  const eligible = active && canGenerateThumbnail(src)
  const cacheKey = eligible ? compactThumbnailCacheKey(src, geometry) : null
  const [retained, setRetained] = useState<{ key: string; url: string | null } | null>(null)
  const { targetWidth, targetHeight, crop } = geometry

  // Never keep a released handle's blob URL in state across inactive periods or key changes.
  if (retained !== null && (!eligible || retained.key !== cacheKey)) {
    setRetained(null)
  }

  useEffect(() => {
    if (!eligible || !cacheKey) {
      return
    }
    let cancelled = false
    let release: (() => void) | null = null
    const request = acquireThumbnail(src, { targetWidth, targetHeight, crop }, cacheKey)
    void request.promise.then((handle) => {
      if (cancelled) {
        handle.release()
        return
      }
      release = handle.release
      setRetained({ key: cacheKey, url: handle.url })
    })
    return () => {
      cancelled = true
      request.cancelWait()
      release?.()
    }
  }, [cacheKey, crop, eligible, src, targetHeight, targetWidth])

  if (!eligible || !cacheKey) {
    return { src, isThumbnail: false }
  }
  if (retained?.key === cacheKey) {
    return { src: retained.url ?? src, isThumbnail: retained.url !== null }
  }
  return { src: undefined, isThumbnail: false }
}
