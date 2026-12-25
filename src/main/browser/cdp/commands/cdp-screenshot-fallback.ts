import { isPlainRecord } from '#shared/validation/plain-record'

export function normalizeScreenshotQuality(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(100, Math.round(value)))
    : undefined
}

function applyFallbackClip(
  image: Electron.NativeImage,
  params: Record<string, unknown> | undefined
): Electron.NativeImage | null {
  if (params?.captureBeyondViewport) {
    // capturePage() only captures the painted viewport.
    return null
  }
  const clip = params?.clip
  if (!clip) {
    return image
  }
  if (!isPlainRecord(clip)) {
    return null
  }
  const x = typeof clip.x === 'number' ? clip.x : Number.NaN
  const y = typeof clip.y === 'number' ? clip.y : Number.NaN
  const width = typeof clip.width === 'number' ? clip.width : Number.NaN
  const height = typeof clip.height === 'number' ? clip.height : Number.NaN
  const scale =
    typeof clip.scale === 'number' && Number.isFinite(clip.scale) && clip.scale > 0 ? clip.scale : 1

  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    return null
  }

  const cropRect = {
    x: Math.round(x * scale),
    y: Math.round(y * scale),
    width: Math.round(width * scale),
    height: Math.round(height * scale)
  }
  const imageSize = image.getSize()
  if (
    cropRect.x < 0 ||
    cropRect.y < 0 ||
    cropRect.width <= 0 ||
    cropRect.height <= 0 ||
    cropRect.x + cropRect.width > imageSize.width ||
    cropRect.y + cropRect.height > imageSize.height
  ) {
    return null
  }

  return image.crop(cropRect)
}

export function encodeNativeImageScreenshot(
  image: Electron.NativeImage,
  params: Record<string, unknown> | undefined
): { data: string } | null {
  if (image.isEmpty()) {
    return null
  }
  const clippedImage = applyFallbackClip(image, params)
  if (!clippedImage || clippedImage.isEmpty()) {
    return null
  }
  const format = params?.format === 'jpeg' ? 'jpeg' : 'png'
  const quality = normalizeScreenshotQuality(params?.quality)
  const buffer = format === 'jpeg' ? clippedImage.toJPEG(quality ?? 90) : clippedImage.toPNG()
  return { data: buffer.toString('base64') }
}
