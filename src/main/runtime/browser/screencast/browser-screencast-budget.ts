import type {
  BrowserScreencastFrameBudget,
  BrowserScreencastViewport
} from '../../../browser/cdp/screencast/browser-screencast-stream-types'
import {
  BROWSER_SCREENCAST_HD_INTERVAL_MS,
  BROWSER_SCREENCAST_HD_MAX_HEIGHT,
  fitHdScreencastDimensions
} from '../../../../shared/browser/screencast/browser-screencast-hd'
import type { BrowserScreencastParams } from './browser-screencast-contracts'

export function normalizeScreencastViewport(
  params: BrowserScreencastViewport
): BrowserScreencastViewport {
  return {
    viewportWidth: clampOptionalInteger(params.viewportWidth, 320, 3840),
    viewportHeight: clampOptionalInteger(params.viewportHeight, 240, 2160),
    deviceScaleFactor: clampOptionalNumber(params.deviceScaleFactor, 1, 4),
    mobile: params.mobile === true
  }
}

export function normalizeScreencastFrameBudget(
  params: BrowserScreencastParams
): BrowserScreencastFrameBudget {
  const maxWidth = clampInteger(params.maxWidth, 320, 3840, 1440)
  const hd = params.hd === 1
  const maxHeight = clampInteger(
    params.maxHeight,
    240,
    hd ? BROWSER_SCREENCAST_HD_MAX_HEIGHT : 2160,
    1200
  )
  return {
    quality: clampInteger(params.quality, 10, 100, 70),
    ...(hd ? fitHdScreencastDimensions(maxWidth, maxHeight) : { maxWidth, maxHeight }),
    everyNthFrame: clampInteger(params.everyNthFrame, 1, 10, 2),
    minFrameIntervalMs: clampInteger(
      params.minFrameIntervalMs,
      hd ? BROWSER_SCREENCAST_HD_INTERVAL_MS : 0,
      1000,
      hd ? BROWSER_SCREENCAST_HD_INTERVAL_MS : 0
    ),
    ...(hd ? { hd } : {})
  }
}

export function hasScreencastViewportSize(viewport: BrowserScreencastViewport): boolean {
  return viewport.viewportWidth !== undefined && viewport.viewportHeight !== undefined
}

export function clampInteger(
  value: number | undefined,
  min: number,
  max: number,
  fallback: number
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback
  }
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function clampOptionalInteger(
  value: number | undefined,
  min: number,
  max: number
): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined
  }
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function clampOptionalNumber(
  value: number | undefined,
  min: number,
  max: number
): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined
  }
  return Math.min(max, Math.max(min, value))
}
