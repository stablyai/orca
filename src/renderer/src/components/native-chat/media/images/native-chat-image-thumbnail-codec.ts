import { shouldContainCoverThumbnail } from '#shared/file-preview/image-thumbnail-fit'
import {
  readRasterImageDimensions,
  type RasterImageDimensions
} from '../../../../../../shared/file-preview/raster-image-dimensions'
import {
  isKnownRasterImageMimeType,
  isRasterImagePreviewDimensions,
  RASTER_IMAGE_PREVIEW_HEADER_MAX_BYTES
} from '../../../../../../shared/file-preview/raster-image-preview-limits'

export { shouldContainCoverThumbnail }

export type ThumbnailCropMode = 'cover-center' | 'cover-top-left' | 'contain'

export type ThumbnailGeometry = {
  targetWidth: number
  targetHeight: number
  crop: ThumbnailCropMode
  /** Stands in for its original in the text: the original's size, and lossless for sharp small text. */
  inline?: boolean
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

export function resolveThumbnailImageClassName(imageClassName: string, contain: boolean): string {
  if (!contain) {
    return imageClassName
  }
  return imageClassName
    .replace(/\bobject-cover\b/g, 'object-contain')
    .replace(/\bobject-left-top\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  let out = ''
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[start + i] ?? 0)
  }
  return out
}

export function formatThumbnailGeometryKey(geometry: ThumbnailGeometry): string {
  return `${geometry.targetWidth}x${geometry.targetHeight}:${geometry.crop}${geometry.inline ? ':inline' : ''}`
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

export type RasterBlobInspection = 'static' | 'skip' | 'blocked'

export type RasterBlobInspectionDetails = {
  status: RasterBlobInspection
  dimensions?: RasterImageDimensions
}

async function readBlobHead(blob: Blob, limit: number): Promise<Uint8Array> {
  return new Uint8Array(await blob.slice(0, Math.min(blob.size, limit)).arrayBuffer())
}

/** Animation changes thumbnail eligibility only. Every known raster needs safe dimensions. */
export async function inspectRasterBlobForThumbnailDetails(
  blob: Blob
): Promise<RasterBlobInspectionDetails> {
  const mime = blob.type.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  let bytes = await readBlobHead(blob, 65_536)
  let dimensions = readRasterImageDimensions(bytes)
  const known = isKnownRasterImageMimeType(mime)
  // JPEG metadata and multi-resolution icons can extend beyond the first 64 KiB.
  if (!dimensions && blob.size > bytes.length && (known || isConfirmedStaticJpeg(bytes))) {
    bytes = await readBlobHead(blob, RASTER_IMAGE_PREVIEW_HEADER_MAX_BYTES)
    dimensions = readRasterImageDimensions(bytes)
  }
  if (!dimensions) {
    return { status: known ? 'blocked' : 'skip' }
  }
  if (!isRasterImagePreviewDimensions(dimensions)) {
    return { status: 'blocked' }
  }
  const isStatic =
    mime === 'image/jpeg' || mime === 'image/jpg'
      ? isConfirmedStaticJpeg(bytes)
      : mime === 'image/bmp'
        ? isConfirmedStaticBmp(bytes)
        : mime === 'image/webp'
          ? isConfirmedStaticWebp(bytes)
          : mime === 'image/png'
            ? isConfirmedStaticPng(bytes)
            : false
  return { status: isStatic ? 'static' : 'skip', dimensions }
}

export async function inspectRasterBlobForThumbnail(blob: Blob): Promise<RasterBlobInspection> {
  return (await inspectRasterBlobForThumbnailDetails(blob)).status
}

export async function isConfirmedStaticRasterBlob(blob: Blob): Promise<boolean> {
  return (await inspectRasterBlobForThumbnail(blob)) === 'static'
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
  if (isSmallSquare) {
    const edge = quantizeDimension(Math.ceil(80 * dpr), 64, 192, 1024)
    return { targetWidth: edge, targetHeight: edge, crop: 'contain' }
  }
  return {
    targetWidth: quantizeDimension(Math.ceil(640 * dpr), 128, 768, 1280),
    targetHeight: quantizeDimension(Math.ceil(320 * dpr), 128, 512, 1024),
    crop: 'contain'
  }
}

/** Whether the width, not the height, limits a contained picture. */
export function isWidthLimited(
  { w, h }: { w: number; h: number },
  { targetWidth, targetHeight }: ThumbnailGeometry
): boolean {
  return w * targetHeight > h * targetWidth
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
  if (
    geometry.crop === 'contain' ||
    shouldContainCoverThumbnail(
      bitmapWidth,
      bitmapHeight,
      geometry.targetWidth,
      geometry.targetHeight
    )
  ) {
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
  // Crop to target aspect first, cap scale at 1 (no upscaling), and skip only when neither crop nor resize is needed.
  const srcAspect = bitmapWidth / bitmapHeight
  const dstAspect = geometry.targetWidth / geometry.targetHeight
  let sx = 0
  let sy = 0
  let sw = bitmapWidth
  let sh = bitmapHeight
  if (srcAspect > dstAspect) {
    sw = Math.min(bitmapWidth, Math.max(1, Math.round(bitmapHeight * dstAspect)))
    sx = geometry.crop === 'cover-top-left' ? 0 : Math.floor((bitmapWidth - sw) / 2)
  } else if (srcAspect < dstAspect) {
    sh = Math.min(bitmapHeight, Math.max(1, Math.round(bitmapWidth / dstAspect)))
    sy = geometry.crop === 'cover-top-left' ? 0 : Math.floor((bitmapHeight - sh) / 2)
  }
  const scale = Math.min(1, geometry.targetWidth / sw, geometry.targetHeight / sh)
  const dw = Math.max(1, Math.round(sw * scale))
  const dh = Math.max(1, Math.round(sh * scale))
  if (sw >= bitmapWidth && sh >= bitmapHeight && dw >= sw && dh >= sh) {
    return null
  }
  return { sx, sy, sw, sh, dw, dh }
}

/** Draws the crop plan onto a scaled canvas and releases the source ImageBitmap before async encoding. */
async function drawAndEncodeThumbnailPlan(
  bitmap: ImageBitmap,
  plan: ThumbnailDrawPlan,
  lossless = false
): Promise<Blob | null> {
  // Chromium writes lossless WebP at quality 1.
  const quality = lossless ? 1 : THUMBNAIL_WEBP_QUALITY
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
        quality
      })
      if (webp.size > 0) {
        canvas.width = 0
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
      canvas.toBlob((blob) => resolve(blob && blob.size > 0 ? blob : null), 'image/webp', quality)
    })
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

/** A null `thumbnail` means the original is shown. */
export type ThumbnailDrawResult = { thumbnail: Blob | null; contain: boolean }

/** Runs in the thumbnail worker, or on the page for a tile the worker could not draw. */
export async function drawThumbnail(
  blob: Blob,
  geometry: ThumbnailGeometry
): Promise<ThumbnailDrawResult> {
  const bitmap = await createImageBitmap(blob)
  try {
    const { width, height } = bitmap
    const contain =
      geometry.crop !== 'contain' &&
      shouldContainCoverThumbnail(width, height, geometry.targetWidth, geometry.targetHeight)
    const plan = computeThumbnailDrawPlan(width, height, geometry)
    const thumbnail = plan && (await drawAndEncodeThumbnailPlan(bitmap, plan, geometry.inline))
    return { thumbnail, contain }
  } finally {
    bitmap.close()
  }
}
