import {
  BROWSER_SCREENCAST_HD_INTERVAL_MS,
  BROWSER_SCREENCAST_HD_MAX_WIDTH,
  BROWSER_SCREENCAST_HD_QUALITY,
  fitHdScreencastDimensions
} from '../../../../src/shared/browser/screencast/browser-screencast-hd'
import type { BrowserScreencastFormat } from './browser-screencast-protocol'

// Common request assembly lives outside platform siblings so .web cannot self-resolve its native import; only mobile density is passed per platform.

export type BrowserStreamLayout = {
  width: number
  height: number
}

export type MobileBrowserScreencastRequest = {
  format: BrowserScreencastFormat
  quality: number
  maxWidth: number
  maxHeight: number
  viewportWidth?: number
  viewportHeight?: number
  deviceScaleFactor?: number
  mobile?: boolean
  everyNthFrame: number
  minFrameIntervalMs: number
  hd?: 1
}

export type MobileBrowserViewMode = 'web' | 'mobile'

export const BROWSER_FRAME_FORMAT: BrowserScreencastFormat = 'jpeg'
export const BROWSER_FRAME_QUALITY = 72
// Do not skip compositor frames: menus can be final static update; time throttling still bounds throughput.
const BROWSER_FRAME_EVERY_NTH_FRAME = 1
export const MOBILE_BROWSER_FRAME_MIN_INTERVAL_MS = 100
const BROWSER_MIN_FRAME_WIDTH = 320
const BROWSER_MIN_FRAME_HEIGHT = 240
const BROWSER_MAX_FRAME_WIDTH = 2400
const BROWSER_MAX_FRAME_HEIGHT = 2160
const BROWSER_MAX_STREAM_SCALE = 2.5

/** What a phone's mobile view asks for when nothing is bounding the frame it gets back. */
export const MOBILE_VIEW_DEVICE_SCALE_FACTOR = 2

export function assembleMobileBrowserScreencastRequest(
  layout: BrowserStreamLayout | null,
  pixelRatio: number,
  viewMode: MobileBrowserViewMode,
  mobileViewDeviceScaleFactor: number,
  hd = false
): MobileBrowserScreencastRequest | null {
  if (
    !layout ||
    !Number.isFinite(layout.width) ||
    !Number.isFinite(layout.height) ||
    layout.width <= 0 ||
    layout.height <= 0
  ) {
    return null
  }
  if (hd) {
    const density = clamp(Number.isFinite(pixelRatio) ? pixelRatio : 1, 1, 3)
    const viewportWidth = Math.max(1, Math.round(layout.width))
    const viewportHeight = Math.max(1, Math.round(layout.height))
    const captureWidth = Math.max(BROWSER_MIN_FRAME_WIDTH, Math.round(viewportWidth * density))
    const captureHeight = Math.max(BROWSER_MIN_FRAME_HEIGHT, Math.round(viewportHeight * density))
    const dimensions =
      viewMode === 'web'
        ? { maxWidth: BROWSER_SCREENCAST_HD_MAX_WIDTH, maxHeight: 1440 }
        : fitHdScreencastDimensions(captureWidth, captureHeight)
    return {
      format: BROWSER_FRAME_FORMAT,
      quality: BROWSER_SCREENCAST_HD_QUALITY,
      ...dimensions,
      everyNthFrame: BROWSER_FRAME_EVERY_NTH_FRAME,
      minFrameIntervalMs: BROWSER_SCREENCAST_HD_INTERVAL_MS,
      hd: 1,
      ...(viewMode === 'mobile'
        ? {
            // Mobile view uses responsive CSS at measured pane size, not capture minimums.
            viewportWidth,
            viewportHeight,
            deviceScaleFactor: Math.max(
              1,
              Math.min(
                density,
                dimensions.maxWidth / viewportWidth,
                dimensions.maxHeight / viewportHeight
              )
            ),
            mobile: true
          }
        : {})
    }
  }
  // Improve image density without desktop viewport params, which would switch Chromium into phone emulation.
  const streamScale = clamp(
    Math.min(Number.isFinite(pixelRatio) ? pixelRatio : 1, BROWSER_MAX_STREAM_SCALE),
    1,
    BROWSER_MAX_STREAM_SCALE
  )
  return {
    format: BROWSER_FRAME_FORMAT,
    quality: BROWSER_FRAME_QUALITY,
    maxWidth: clamp(
      Math.round(layout.width * streamScale),
      BROWSER_MIN_FRAME_WIDTH,
      BROWSER_MAX_FRAME_WIDTH
    ),
    maxHeight: clamp(
      Math.round(layout.height * streamScale),
      BROWSER_MIN_FRAME_HEIGHT,
      BROWSER_MAX_FRAME_HEIGHT
    ),
    everyNthFrame: BROWSER_FRAME_EVERY_NTH_FRAME,
    minFrameIntervalMs: MOBILE_BROWSER_FRAME_MIN_INTERVAL_MS,
    ...(viewMode === 'mobile'
      ? {
          // Mobile view uses responsive CSS at measured pane size, not fixed device preset.
          viewportWidth: Math.round(layout.width),
          viewportHeight: Math.round(layout.height),
          deviceScaleFactor: mobileViewDeviceScaleFactor,
          mobile: true
        }
      : {})
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}
