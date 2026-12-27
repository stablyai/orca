import { getResponsiveLayoutMetrics } from '../../layout/responsive-layout-metrics'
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
}

export type MobileBrowserViewMode = 'web' | 'mobile'

export type AssembleMobileBrowserScreencastOptions = {
  sizeDesktopToPane?: boolean
  frameAreaBudget?: number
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

/** What a phone's mobile view asks for when nothing is bounding the frame it gets back. */
export const MOBILE_VIEW_DEVICE_SCALE_FACTOR = 2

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

export function desiredPaneDeviceScaleFactor(
  pixelRatio: number,
  viewMode: MobileBrowserViewMode
): number {
  if (viewMode === 'mobile') {
    return MOBILE_VIEW_DEVICE_SCALE_FACTOR
  }
  const finiteRatio = Number.isFinite(pixelRatio) ? pixelRatio : 1
  return clamp(Math.round(finiteRatio * 100) / 100, 1, MOBILE_VIEW_DEVICE_SCALE_FACTOR)
}

export function assembleMobileBrowserScreencastRequest(
  layout: BrowserStreamLayout | null,
  pixelRatio: number,
  viewMode: MobileBrowserViewMode,
  paneDeviceScaleFactor: number,
  options?: AssembleMobileBrowserScreencastOptions
): MobileBrowserScreencastRequest | null {
  if (!layout || layout.width <= 0 || layout.height <= 0) {
    return null
  }
  const sizesViewportToPane =
    viewMode === 'mobile' || (viewMode === 'web' && options?.sizeDesktopToPane === true)
  const viewportWidth = Math.round(layout.width)
  const viewportHeight = Math.round(layout.height)
  const streamScale = clamp(
    Math.min(Number.isFinite(pixelRatio) ? pixelRatio : 1, BROWSER_MAX_STREAM_SCALE),
    1,
    BROWSER_MAX_STREAM_SCALE
  )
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
    // Keep desktop-fit bitmaps within the WebView bridge cap while CSS layout stays at full pane width.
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
