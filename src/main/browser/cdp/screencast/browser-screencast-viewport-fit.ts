import type { NativeImage } from 'electron'
import type {
  BrowserScreencastOptions,
  BrowserScreencastViewport,
  ScreencastImageSize
} from './browser-screencast-stream-types'

export const SCREENCAST_MAX_WIDTH = 3840
export const SCREENCAST_MAX_HEIGHT = 2160

export function screencastViewportScale(viewport: BrowserScreencastViewport): number {
  const dpr = positiveNumber(viewport.deviceScaleFactor) ?? 1
  return Math.min(
    1,
    SCREENCAST_MAX_WIDTH / ((positiveInteger(viewport.viewportWidth) ?? 1) * dpr),
    SCREENCAST_MAX_HEIGHT / ((positiveInteger(viewport.viewportHeight) ?? 1) * dpr)
  )
}

export function canCaptureNativeScreencastViewport(options: BrowserScreencastOptions): boolean {
  const scale = screencastViewportScale(options) * (options.deviceScaleFactor ?? 1)
  return (
    Math.round((options.viewportWidth ?? 0) * scale) <= options.maxWidth &&
    Math.round((options.viewportHeight ?? 0) * scale) <= options.maxHeight
  )
}

function isNear(value: number, expected: number): boolean {
  return Math.abs(value - expected) <= Math.max(2, expected * 0.02)
}

function scaleToFit(
  width: number,
  height: number,
  maxWidth: number,
  maxHeight: number
): {
  width: number
  height: number
} {
  const scale = Math.min(1, maxWidth / width, maxHeight / height)
  return {
    width: Math.round(width * scale),
    height: Math.round(height * scale)
  }
}

// capturePage returns device pixels; enforce the same frame cap used by live captures.
export function scaleSnapshotToFit(
  image: NativeImage,
  options: BrowserScreencastOptions
): NativeImage {
  const size = image.getSize()
  if (!size.width || !size.height) {
    return image
  }
  const fitted = scaleToFit(size.width, size.height, options.maxWidth, options.maxHeight)
  if (fitted.width === size.width && fitted.height === size.height) {
    return image
  }
  return image.resize(fitted)
}

function isNearSize(
  actual: { width: number; height: number },
  expected: { width: number; height: number }
): boolean {
  return isNear(actual.width, expected.width) && isNear(actual.height, expected.height)
}

export function isLiveFrameCompatibleWithViewport(
  imageSize: ScreencastImageSize | null,
  options: BrowserScreencastOptions
): boolean {
  const viewportWidth = positiveInteger(options.viewportWidth)
  const viewportHeight = positiveInteger(options.viewportHeight)
  if (!viewportWidth || !viewportHeight) {
    return true
  }
  if (!imageSize) {
    return true
  }
  const deviceScaleFactor = positiveNumber(options.deviceScaleFactor) ?? 1
  const cssViewport = { width: viewportWidth, height: viewportHeight }
  const deviceViewport = {
    width: Math.round(viewportWidth * deviceScaleFactor),
    height: Math.round(viewportHeight * deviceScaleFactor)
  }
  const scaledDeviceViewport = scaleToFit(
    deviceViewport.width,
    deviceViewport.height,
    options.maxWidth,
    options.maxHeight
  )
  // Accept CSS, DPR and capped bitmap sizes; reject incompatible host-surface frames.
  return (
    isNearSize(imageSize, cssViewport) ||
    isNearSize(imageSize, deviceViewport) ||
    isNearSize(imageSize, scaledDeviceViewport)
  )
}

export function positiveInteger(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : null
}

export function positiveNumber(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

/** CDP `Page.captureScreenshot` clip scale that keeps output inside `maxWidth`/`maxHeight` under emulated DPR. */
export function screencastScreenshotClip(
  viewportWidth: number | null,
  viewportHeight: number | null,
  options: BrowserScreencastOptions
): { x: 0; y: 0; width: number; height: number; scale: number } | undefined {
  if (!viewportWidth || !viewportHeight) {
    return undefined
  }
  const dpr = positiveNumber(options.deviceScaleFactor) ?? 1
  const scale = Math.min(
    1,
    options.maxWidth / (viewportWidth * dpr),
    options.maxHeight / (viewportHeight * dpr)
  )
  return { x: 0, y: 0, width: viewportWidth, height: viewportHeight, scale }
}
