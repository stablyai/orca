export type ThumbnailCropMode = 'cover-center' | 'cover-top-left' | 'contain'

export type ThumbnailGeometry = {
  targetWidth: number
  targetHeight: number
  crop: ThumbnailCropMode
}

export type ThumbnailDrawPlan = {
  sx: number
  sy: number
  sw: number
  sh: number
  dw: number
  dh: number
}

const THUMBNAIL_WEBP_QUALITY = 0.92

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  let out = ''
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[start + i] ?? 0)
  }
  return out
}

export function formatThumbnailGeometryKey(geometry: ThumbnailGeometry): string {
  return `${geometry.targetWidth}x${geometry.targetHeight}:${geometry.crop}`
}

export async function hashThumbnailSourceFallback(src: string): Promise<string | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle?.digest) {
    return null
  }
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(src))
    let hex = ''
    for (const byte of new Uint8Array(digest)) {
      hex += byte.toString(16).padStart(2, '0')
    }
    return hex
  } catch {
    return null
  }
}

/** Async SHA-256 key for inline data URLs so megabyte strings are neither pinned nor hashed on render. */
export async function computeCompactThumbnailCacheKey(
  src: string,
  geometry: ThumbnailGeometry
): Promise<string | null> {
  const geomKey = formatThumbnailGeometryKey(geometry)
  if (!/^data:/i.test(src)) {
    return `${src}\0${geomKey}`
  }
  const hex = await hashThumbnailSourceFallback(src)
  return hex ? `data:${src.length}:${hex}\0${geomKey}` : null
}

export function isConfirmedStaticJpeg(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
}

export function isConfirmedStaticBmp(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d
}

/** Positively proves static WebP (VP8/VP8L or VP8X without animation bit); fails closed otherwise. */
export function isConfirmedStaticWebp(bytes: Uint8Array): boolean {
  if (bytes.length < 16 || readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WEBP') {
    return false
  }
  const chunk = readAscii(bytes, 12, 4)
  if (chunk === 'VP8 ' || chunk === 'VP8L') {
    return true
  }
  return chunk === 'VP8X' && bytes.length >= 21 && (bytes[20] & 0x02) === 0
}

/** Positively proves static PNG by observing IDAT before any acTL chunk; fails closed if truncated. */
export function isConfirmedStaticPng(bytes: Uint8Array): boolean {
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
      return false
    }
    if (type === 'IDAT') {
      return true
    }
    if (type === 'IEND') {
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

export async function isConfirmedStaticRasterBlob(blob: Blob): Promise<boolean> {
  const mime = blob.type.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (mime === 'image/jpeg' || mime === 'image/jpg') {
    return isConfirmedStaticJpeg(new Uint8Array(await blob.slice(0, 4).arrayBuffer()))
  }
  if (mime === 'image/bmp') {
    return isConfirmedStaticBmp(new Uint8Array(await blob.slice(0, 4).arrayBuffer()))
  }
  if (mime === 'image/webp') {
    return isConfirmedStaticWebp(new Uint8Array(await blob.slice(0, 32).arrayBuffer()))
  }
  if (mime === 'image/png') {
    return isConfirmedStaticPng(new Uint8Array(await blob.slice(0, 65_536).arrayBuffer()))
  }
  // Skip GIF, SVG, APNG, AVIF, and unknown MIME types so animations and vectors are preserved.
  return false
}

function quantizeDimension(px: number, step: number, min: number, max: number): number {
  const stepped = Math.ceil(px / step) * step
  return Math.min(Math.max(stepped, min), max)
}

export function resolveNativeChatTileGeometry(
  className: string,
  imageClassName: string,
  measuredCssSize: { width: number; height: number } | null
): ThumbnailGeometry {
  const dpr =
    typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
      ? Math.min(Math.max(window.devicePixelRatio, 1), 3)
      : 2
  const isCover = /\bobject-cover\b/.test(imageClassName)
  const isSmallSquare = className.trim() === 'size-20'
  if (isCover) {
    const cssWidth =
      measuredCssSize && measuredCssSize.width > 0
        ? measuredCssSize.width
        : isSmallSquare
          ? 80
          : 240
    const cssHeight =
      measuredCssSize && measuredCssSize.height > 0
        ? measuredCssSize.height
        : isSmallSquare
          ? 80
          : 240
    // Quantize one scale along the longer edge so non-square cover tiles preserve exact aspect ratio.
    const maxCss = Math.max(cssWidth, cssHeight)
    const targetMax = quantizeDimension(Math.ceil(maxCss * dpr), 64, 192, 1024)
    const scale = targetMax / maxCss
    return {
      targetWidth: Math.max(1, Math.round(cssWidth * scale)),
      targetHeight: Math.max(1, Math.round(cssHeight * scale)),
      crop: /\bobject-left-top\b/.test(imageClassName) ? 'cover-top-left' : 'cover-center'
    }
  }
  // Fixed DPR-scaled bounds for contain tiles so auto-sized images never oscillate on ResizeObserver.
  return {
    targetWidth: quantizeDimension(Math.ceil(640 * dpr), 128, 768, 1280),
    targetHeight: quantizeDimension(Math.ceil(320 * dpr), 128, 512, 1024),
    crop: 'contain'
  }
}

/** Computes a crop-before-resize plan for cover tiles so wide panoramas never upscale below Retina DPI. */
export function computeThumbnailDrawPlan(
  bitmapWidth: number,
  bitmapHeight: number,
  geometry: ThumbnailGeometry
): ThumbnailDrawPlan | null {
  if (bitmapWidth <= 0 || bitmapHeight <= 0) {
    return null
  }
  if (geometry.crop === 'contain') {
    if (bitmapWidth <= geometry.targetWidth && bitmapHeight <= geometry.targetHeight) {
      return null
    }
    const scale = Math.min(geometry.targetWidth / bitmapWidth, geometry.targetHeight / bitmapHeight)
    return {
      sx: 0,
      sy: 0,
      sw: bitmapWidth,
      sh: bitmapHeight,
      dw: Math.max(1, Math.round(bitmapWidth * scale)),
      dh: Math.max(1, Math.round(bitmapHeight * scale))
    }
  }
  // Never upscale if either source dimension is already within the physical target box.
  if (bitmapWidth <= geometry.targetWidth || bitmapHeight <= geometry.targetHeight) {
    return null
  }
  const srcAspect = bitmapWidth / bitmapHeight
  const dstAspect = geometry.targetWidth / geometry.targetHeight
  if (srcAspect > dstAspect) {
    const sw = Math.max(1, Math.round(bitmapHeight * dstAspect))
    const sx = geometry.crop === 'cover-top-left' ? 0 : Math.floor((bitmapWidth - sw) / 2)
    return {
      sx,
      sy: 0,
      sw,
      sh: bitmapHeight,
      dw: geometry.targetWidth,
      dh: geometry.targetHeight
    }
  }
  const sh = Math.max(1, Math.round(bitmapWidth / dstAspect))
  const sy = geometry.crop === 'cover-top-left' ? 0 : Math.floor((bitmapHeight - sh) / 2)
  return {
    sx: 0,
    sy,
    sw: bitmapWidth,
    sh,
    dw: geometry.targetWidth,
    dh: geometry.targetHeight
  }
}

/** Draws the crop plan onto a scaled canvas and releases the source ImageBitmap before async encoding. */
export async function drawAndEncodeThumbnailPlan(
  bitmap: ImageBitmap,
  plan: ThumbnailDrawPlan
): Promise<Blob | null> {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(plan.dw, plan.dh)
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      bitmap.close()
      return null
    }
    try {
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(bitmap, plan.sx, plan.sy, plan.sw, plan.sh, 0, 0, plan.dw, plan.dh)
    } finally {
      bitmap.close()
    }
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
  canvas.width = plan.dw
  canvas.height = plan.dh
  try {
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      bitmap.close()
      return null
    }
    try {
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(bitmap, plan.sx, plan.sy, plan.sw, plan.sh, 0, 0, plan.dw, plan.dh)
    } finally {
      bitmap.close()
    }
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
