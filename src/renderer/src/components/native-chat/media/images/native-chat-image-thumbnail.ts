import { useEffect, useState } from 'react'

const MAX_THUMBNAIL_CACHE_ENTRIES = 128
const THUMBNAIL_WEBP_QUALITY = 0.92
const SMALL_TILE_CLASS = 'size-20'

type ThumbnailCacheEntry = {
  key: string
  url: string | null
  refs: number
}

const thumbnailCache = new Map<string, ThumbnailCacheEntry>()
const inFlightThumbnails = new Map<string, Promise<string | null>>()

function thumbnailCacheKey(src: string, maxDim: number): string {
  return `${src}\0${maxDim}`
}

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  let out = ''
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[start + i] ?? 0)
  }
  return out
}

/** VP8X bit 1 (0x02) marks animated WebP; skip downscaling so animations keep playing. */
export function isAnimatedWebp(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 21 &&
    readAscii(bytes, 0, 4) === 'RIFF' &&
    readAscii(bytes, 8, 4) === 'WEBP' &&
    readAscii(bytes, 12, 4) === 'VP8X' &&
    (bytes[20] & 0x02) !== 0
  )
}

/** APNG places an `acTL` chunk before `IDAT`; skip downscaling so animations keep playing. */
export function isAnimatedPng(bytes: Uint8Array): boolean {
  if (
    bytes.length < 16 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    return false
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 8
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset)
    const type = readAscii(bytes, offset + 4, 4)
    if (type === 'acTL') {
      return true
    }
    if (type === 'IDAT' || type === 'IEND') {
      return false
    }
    const next = offset + 12 + length
    if (next <= offset || next > bytes.length) {
      return false
    }
    offset = next
  }
  return false
}

async function shouldSkipThumbnailDownscale(blob: Blob): Promise<boolean> {
  const mime = blob.type.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (mime === 'image/gif' || mime === 'image/svg+xml') {
    return true
  }
  if (mime === 'image/webp') {
    const header = new Uint8Array(await blob.slice(0, 32).arrayBuffer())
    return isAnimatedWebp(header)
  }
  if (mime === 'image/png') {
    const slice = new Uint8Array(await blob.slice(0, 65_536).arrayBuffer())
    return isAnimatedPng(slice)
  }
  return false
}

export function resolveNativeChatTileMaxDim(className: string): number {
  const dpr =
    typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
      ? Math.min(Math.max(window.devicePixelRatio, 1), 3)
      : 2
  // 80px square tiles need at most 240px at 3x DPR; larger card/comment tiles need up to 768-1024px.
  if (className.trim() === SMALL_TILE_CLASS) {
    return dpr > 2 ? 384 : 256
  }
  return dpr > 2 ? 1024 : 768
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

async function encodeScaledBitmap(
  bitmap: ImageBitmap,
  width: number,
  height: number
): Promise<Blob | null> {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      return null
    }
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, width, height)
    try {
      const webp = await canvas.convertToBlob({
        type: 'image/webp',
        quality: THUMBNAIL_WEBP_QUALITY
      })
      if (webp.size > 0) {
        return webp
      }
    } catch {
      // Fall through to PNG if WebP encoding is unavailable.
    }
    return canvas.convertToBlob({ type: 'image/png' })
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  try {
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      return null
    }
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, width, height)
    return await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(
        (blob) => resolve(blob && blob.size > 0 ? blob : null),
        'image/webp',
        THUMBNAIL_WEBP_QUALITY
      )
    })
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

async function generateThumbnailUrl(src: string, maxDim: number): Promise<string | null> {
  let bitmap: ImageBitmap | null = null
  try {
    const response = await fetch(src)
    if (!response.ok) {
      return null
    }
    const blob = await response.blob()
    if (await shouldSkipThumbnailDownscale(blob)) {
      return null
    }
    bitmap = await createImageBitmap(blob)
    const largestDim = Math.max(bitmap.width, bitmap.height)
    if (largestDim <= maxDim || bitmap.width <= 0 || bitmap.height <= 0) {
      return null
    }
    const scale = maxDim / largestDim
    const targetWidth = Math.max(1, Math.round(bitmap.width * scale))
    const targetHeight = Math.max(1, Math.round(bitmap.height * scale))
    const thumbBlob = await encodeScaledBitmap(bitmap, targetWidth, targetHeight)
    return thumbBlob ? URL.createObjectURL(thumbBlob) : null
  } catch {
    return null
  } finally {
    bitmap?.close()
  }
}

function touchCacheEntry(entry: ThumbnailCacheEntry): void {
  thumbnailCache.delete(entry.key)
  thumbnailCache.set(entry.key, entry)
}

function evictUnusedThumbnails(): void {
  if (thumbnailCache.size <= MAX_THUMBNAIL_CACHE_ENTRIES) {
    return
  }
  for (const [key, entry] of thumbnailCache) {
    if (thumbnailCache.size <= MAX_THUMBNAIL_CACHE_ENTRIES) {
      break
    }
    if (entry.refs > 0) {
      continue
    }
    thumbnailCache.delete(key)
    if (entry.url) {
      URL.revokeObjectURL(entry.url)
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
      evictUnusedThumbnails()
    }
  }
}

async function acquireThumbnail(
  src: string,
  maxDim: number
): Promise<{ url: string | null; release: () => void }> {
  const key = thumbnailCacheKey(src, maxDim)
  const existing = thumbnailCache.get(key)
  if (existing) {
    return { url: existing.url, release: retainEntry(existing) }
  }
  let pending = inFlightThumbnails.get(key)
  if (!pending) {
    pending = generateThumbnailUrl(src, maxDim).finally(() => {
      inFlightThumbnails.delete(key)
    })
    inFlightThumbnails.set(key, pending)
  }
  const url = await pending
  const cached = thumbnailCache.get(key)
  if (cached) {
    return { url: cached.url, release: retainEntry(cached) }
  }
  const entry: ThumbnailCacheEntry = { key, url, refs: 0 }
  thumbnailCache.set(key, entry)
  const release = retainEntry(entry)
  evictUnusedThumbnails()
  return { url: entry.url, release }
}

/** Downscale local/data tile images off-thread to Retina-sized WebP blobs so Skia never caches 4K tiles. */
export function useNativeChatImageThumbnail(
  src: string | undefined,
  active: boolean,
  maxDim: number
): { src: string | undefined; isThumbnail: boolean } {
  const eligible = active && canGenerateThumbnail(src)
  const cacheKey = eligible ? thumbnailCacheKey(src, maxDim) : null
  const [resolved, setResolved] = useState<{ key: string; url: string | null } | null>(null)

  useEffect(() => {
    if (!eligible || !cacheKey) {
      return
    }
    let cancelled = false
    let release: (() => void) | null = null
    void acquireThumbnail(src, maxDim).then((handle) => {
      if (cancelled) {
        handle.release()
        return
      }
      release = handle.release
      setResolved({ key: cacheKey, url: handle.url })
    })
    return () => {
      cancelled = true
      release?.()
    }
  }, [cacheKey, eligible, maxDim, src])

  if (!eligible || !cacheKey) {
    return { src, isThumbnail: false }
  }
  const cached = thumbnailCache.get(cacheKey)
  if (cached) {
    return { src: cached.url ?? src, isThumbnail: cached.url !== null }
  }
  if (resolved?.key === cacheKey) {
    return { src: resolved.url ?? src, isThumbnail: resolved.url !== null }
  }
  // Keep placeholder box briefly while off-thread decode runs so the full-res original never enters GPU cache.
  return { src: undefined, isThumbnail: false }
}
