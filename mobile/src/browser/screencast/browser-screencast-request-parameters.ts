import { getResponsiveLayoutMetrics } from '../../layout/responsive-layout-metrics'
import type { BrowserScreencastFormat } from './browser-screencast-protocol'

export type BrowserStreamLayout = {
  width: number
  height: number
}

export type MobileBrowserScreencastRequest = {
  format: BrowserScreencastFormat
  quality: number
  maxWidth: number
  maxHeight: number
  maxStillFrameBytes?: number
  viewportWidth?: number
  viewportHeight?: number
  deviceScaleFactor?: number
  mobile?: boolean
  everyNthFrame: number
  minFrameIntervalMs: number
}

export type MobileBrowserViewMode = 'web' | 'mobile'

export type AssembleMobileBrowserScreencastOptions = {
  sizeDesktopToPane?: boolean
  frameAreaBudget?: number
  maxStillFrameBytes?: number
}

export const BROWSER_FRAME_FORMAT: BrowserScreencastFormat = 'jpeg'
export const BROWSER_FRAME_QUALITY = 72
// Do not skip compositor frames: menus can be final static update; server credit windowing governs slow links dynamically.
const BROWSER_FRAME_EVERY_NTH_FRAME = 1
export const MOBILE_BROWSER_FRAME_MIN_INTERVAL_MS = 33
const BROWSER_MIN_FRAME_WIDTH = 320
const BROWSER_MIN_FRAME_HEIGHT = 240
const BROWSER_MAX_FRAME_WIDTH = 2400
const BROWSER_MAX_FRAME_HEIGHT = 2160
const BROWSER_MAX_STREAM_SCALE = 2.5

// Wide/tablet panes have room for a desktop layout sized to the pane; phones and Slide Over keep host-sized `web` mode.
export const DESKTOP_PANE_FIT_MIN_WIDTH = 600
export const DESKTOP_PANE_FIT_MIN_HEIGHT = 450

export function shouldSizeDesktopBrowserToPane(
  layout: BrowserStreamLayout | null,
  windowSize?: BrowserStreamLayout | null
): boolean {
  if (!layout || layout.width < DESKTOP_PANE_FIT_MIN_WIDTH || layout.height <= 0) {
    return false
  }
  // Keep tablet panes fitted even while an on-screen keyboard temporarily shortens the pane height.
  const isTabletWindow =
    windowSize != null &&
    getResponsiveLayoutMetrics(windowSize.width, windowSize.height).isTabletLayout
  return isTabletWindow || layout.height >= DESKTOP_PANE_FIT_MIN_HEIGHT
}

export function assembleMobileBrowserScreencastRequest(
  layout: BrowserStreamLayout | null,
  pixelRatio: number,
  viewMode: MobileBrowserViewMode,
  options?: AssembleMobileBrowserScreencastOptions
): MobileBrowserScreencastRequest | null {
  if (!layout || layout.width <= 0 || layout.height <= 0) {
    return null
  }
  const sizesViewportToPane =
    viewMode === 'mobile' || (viewMode === 'web' && options?.sizeDesktopToPane === true)
  const viewportWidth = Math.round(layout.width)
  const viewportHeight = Math.round(layout.height)
  const ratio = Number.isFinite(pixelRatio) ? pixelRatio : 1
  // Keep the guest sharp enough for a still even when live images have to be smaller.
  const dpr = Math.round(ratio * 100) / 100
  const paneDeviceScaleFactor = viewMode === 'mobile' ? clamp(dpr, 2, 3) : clamp(dpr, 1, 2)
  const streamScale = clamp(ratio, 1, BROWSER_MAX_STREAM_SCALE)
  let maxWidth = clamp(
    Math.round(layout.width * streamScale),
    BROWSER_MIN_FRAME_WIDTH,
    BROWSER_MAX_FRAME_WIDTH
  )
  let maxHeight = clamp(
    Math.round(layout.height * streamScale),
    BROWSER_MIN_FRAME_HEIGHT,
    BROWSER_MAX_FRAME_HEIGHT
  )
  const frameAreaBudget = options?.frameAreaBudget
  if (
    sizesViewportToPane &&
    typeof frameAreaBudget === 'number' &&
    Number.isFinite(frameAreaBudget) &&
    frameAreaBudget > 0
  ) {
    // Cap the live bitmap independently of the CSS viewport and its pixel density.
    const budgeted = fitFrameDimensionsToAreaBudget(
      viewportWidth,
      viewportHeight,
      paneDeviceScaleFactor,
      frameAreaBudget
    )
    maxWidth = budgeted.maxWidth
    maxHeight = budgeted.maxHeight
  }
  return {
    format: BROWSER_FRAME_FORMAT,
    quality: BROWSER_FRAME_QUALITY,
    maxWidth,
    maxHeight,
    ...(options?.maxStillFrameBytes ? { maxStillFrameBytes: options.maxStillFrameBytes } : {}),
    everyNthFrame: BROWSER_FRAME_EVERY_NTH_FRAME,
    minFrameIntervalMs: MOBILE_BROWSER_FRAME_MIN_INTERVAL_MS,
    ...(sizesViewportToPane
      ? {
          viewportWidth,
          viewportHeight,
          deviceScaleFactor: paneDeviceScaleFactor,
          mobile: viewMode === 'mobile'
        }
      : {})
  }
}

function fitFrameDimensionsToAreaBudget(
  viewportWidth: number,
  viewportHeight: number,
  deviceScaleFactor: number,
  frameAreaBudget: number
): { maxWidth: number; maxHeight: number } {
  const desiredWidth = Math.max(
    BROWSER_MIN_FRAME_WIDTH,
    Math.round(viewportWidth * deviceScaleFactor)
  )
  const desiredHeight = Math.max(
    BROWSER_MIN_FRAME_HEIGHT,
    Math.round(viewportHeight * deviceScaleFactor)
  )
  let maxWidth = clamp(desiredWidth, BROWSER_MIN_FRAME_WIDTH, BROWSER_MAX_FRAME_WIDTH)
  let maxHeight = clamp(desiredHeight, BROWSER_MIN_FRAME_HEIGHT, BROWSER_MAX_FRAME_HEIGHT)
  const area = maxWidth * maxHeight
  if (area <= frameAreaBudget) {
    return { maxWidth, maxHeight }
  }
  const scale = Math.sqrt(frameAreaBudget / area)
  maxWidth = clamp(Math.floor(maxWidth * scale), BROWSER_MIN_FRAME_WIDTH, BROWSER_MAX_FRAME_WIDTH)
  maxHeight = clamp(
    Math.floor(maxHeight * scale),
    BROWSER_MIN_FRAME_HEIGHT,
    BROWSER_MAX_FRAME_HEIGHT
  )
  // Re-bound the other axis when an extreme aspect ratio hits a minimum floor.
  if (maxWidth * maxHeight > frameAreaBudget) {
    if (maxHeight === BROWSER_MIN_FRAME_HEIGHT) {
      maxWidth = clamp(
        Math.floor(frameAreaBudget / maxHeight),
        BROWSER_MIN_FRAME_WIDTH,
        BROWSER_MAX_FRAME_WIDTH
      )
    } else if (maxWidth === BROWSER_MIN_FRAME_WIDTH) {
      maxHeight = clamp(
        Math.floor(frameAreaBudget / maxWidth),
        BROWSER_MIN_FRAME_HEIGHT,
        BROWSER_MAX_FRAME_HEIGHT
      )
    }
  }
  return { maxWidth, maxHeight }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}
