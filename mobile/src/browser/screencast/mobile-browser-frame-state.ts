import type { BrowserScreencastFrameMetadata } from './browser-screencast-protocol'
import {
  clampBrowserZoomState,
  type BrowserFrameGeometry,
  type BrowserPoint,
  type BrowserZoomState
} from '../page-interaction/browser-touch-geometry'
import type { MobileBrowserViewMode } from './browser-screencast-request-parameters'

export type FrameLayer = 0 | 1
export type PinchGesture = {
  distance: number
  scale: number
  anchorX: number
  anchorY: number
}
export type BrowserFrameCacheEntry = {
  uri: string
  metadata: BrowserScreencastFrameMetadata
}
export const MIN_ZOOM = 1
export const MAX_ZOOM = 3.5
export const ZOOM_ACTIVE_EPSILON = 0.01
// Enter pinch from 1x only when finger separation outpaces midpoint travel; defer single-finger-only separation so staggered parallel drags along the finger axis do not false-lock into pinch.
const PINCH_START_DISTANCE_PX = 16
const PINCH_BOTH_FINGERS_MOVED_PX = 6
const PINCH_SINGLE_FINGER_DISTANCE_PX = 48
const PINCH_SINGLE_FINGER_DELAY_MS = 80

export type BrowserMultiTouchState = {
  pinch: PinchGesture | null
  startA: BrowserPoint
  startB: BrowserPoint
  unmatchedMoveAt: number | null
  startMid: BrowserPoint
  prevMid: BrowserPoint
  mode: 'undecided' | 'pinch' | 'scroll'
}

export type BrowserMultiTouchStep =
  | { kind: 'idle' }
  | { kind: 'zoom'; nextZoom: BrowserZoomState }
  | { kind: 'scroll'; point: BrowserPoint; dx: number; dy: number }

export const isBrowserZoomed = (zoom: BrowserZoomState): boolean =>
  zoom.scale > MIN_ZOOM + ZOOM_ACTIVE_EPSILON
const BROWSER_FRAME_CACHE_LIMIT = 4
const browserFrameCache = new Map<string, BrowserFrameCacheEntry>()

export function makeBrowserFrameCacheKey(
  worktreeId: string,
  browserPageId: string | null,
  viewMode: MobileBrowserViewMode
): string | null {
  return browserPageId ? `${worktreeId}:${browserPageId}:${viewMode}` : null
}

export function getCachedBrowserFrame(cacheKey: string | null): BrowserFrameCacheEntry | null {
  if (!cacheKey) {
    return null
  }
  const cached = browserFrameCache.get(cacheKey)
  if (!cached) {
    return null
  }
  browserFrameCache.delete(cacheKey)
  browserFrameCache.set(cacheKey, cached)
  return cached
}

export function peekCachedBrowserFrame(cacheKey: string | null): BrowserFrameCacheEntry | null {
  return cacheKey ? (browserFrameCache.get(cacheKey) ?? null) : null
}

export function cacheBrowserFrame(cacheKey: string | null, entry: BrowserFrameCacheEntry): void {
  if (!cacheKey) {
    return
  }
  browserFrameCache.delete(cacheKey)
  browserFrameCache.set(cacheKey, entry)
  while (browserFrameCache.size > BROWSER_FRAME_CACHE_LIMIT) {
    const oldestKey = browserFrameCache.keys().next().value
    if (typeof oldestKey !== 'string') {
      break
    }
    browserFrameCache.delete(oldestKey)
  }
}

export function browserFrameMetadataEqual(
  a: BrowserScreencastFrameMetadata | null,
  b: BrowserScreencastFrameMetadata
): boolean {
  return (
    a?.deviceWidth === b.deviceWidth &&
    a?.deviceHeight === b.deviceHeight &&
    a?.pageScaleFactor === b.pageScaleFactor &&
    a?.zoomFactor === b.zoomFactor
  )
}

export function browserErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

export function shouldSurfaceBrowserError(message: string): boolean {
  const normalized = message.toLowerCase()
  // Transient selector_not_found from automation must not replace usable browser frame.
  return !normalized.includes('selector_not_found') && !normalized.includes('selector not found')
}

function pointDistance(a: BrowserPoint, b: BrowserPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

export function createPinchGesture(
  a: BrowserPoint,
  b: BrowserPoint,
  geometry: BrowserFrameGeometry | null,
  zoom: BrowserZoomState
): PinchGesture | null {
  if (!geometry) {
    return null
  }
  const distance = pointDistance(a, b)
  if (distance < 8) {
    return null
  }
  const centerX = (a.x + b.x) / 2
  const centerY = (a.y + b.y) / 2
  const frameCenterX = geometry.offsetX + geometry.renderedWidth / 2 + zoom.offsetX
  const frameCenterY = geometry.offsetY + geometry.renderedHeight / 2 + zoom.offsetY
  return {
    distance,
    scale: zoom.scale,
    anchorX: (centerX - frameCenterX) / zoom.scale,
    anchorY: (centerY - frameCenterY) / zoom.scale
  }
}

export function updatePinchZoom(
  a: BrowserPoint,
  b: BrowserPoint,
  geometry: BrowserFrameGeometry | null,
  pinch: PinchGesture
): BrowserZoomState | null {
  if (!geometry) {
    return null
  }
  const nextScale = Math.min(
    MAX_ZOOM,
    Math.max(MIN_ZOOM, (pinch.scale * pointDistance(a, b)) / pinch.distance)
  )
  const centerX = (a.x + b.x) / 2
  const centerY = (a.y + b.y) / 2
  const baseCenterX = geometry.offsetX + geometry.renderedWidth / 2
  const baseCenterY = geometry.offsetY + geometry.renderedHeight / 2
  return clampBrowserZoomState(
    {
      scale: nextScale,
      offsetX: centerX - baseCenterX - pinch.anchorX * nextScale,
      offsetY: centerY - baseCenterY - pinch.anchorY * nextScale
    },
    geometry,
    MIN_ZOOM,
    MAX_ZOOM
  )
}

function pointMidpoint(a: BrowserPoint, b: BrowserPoint): BrowserPoint {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

export function beginBrowserMultiTouch(
  a: BrowserPoint,
  b: BrowserPoint,
  geometry: BrowserFrameGeometry | null,
  zoom: BrowserZoomState
): BrowserMultiTouchState {
  const mid = pointMidpoint(a, b)
  return {
    pinch: createPinchGesture(a, b, geometry, zoom),
    startA: { ...a },
    startB: { ...b },
    unmatchedMoveAt: null,
    startMid: mid,
    prevMid: mid,
    mode: isBrowserZoomed(zoom) ? 'pinch' : 'undecided'
  }
}

export function stepBrowserMultiTouch(
  state: BrowserMultiTouchState,
  a: BrowserPoint,
  b: BrowserPoint,
  geometry: BrowserFrameGeometry | null,
  scrollStartSlop: number,
  now: number
): BrowserMultiTouchStep {
  const mid = pointMidpoint(a, b)
  if (state.mode === 'undecided') {
    const distanceGain = state.pinch ? pointDistance(a, b) - state.pinch.distance : 0
    const midTravel = pointDistance(mid, state.startMid)
    const bothMoved =
      pointDistance(a, state.startA) >= PINCH_BOTH_FINGERS_MOVED_PX &&
      pointDistance(b, state.startB) >= PINCH_BOTH_FINGERS_MOVED_PX
    const pinchCandidate = distanceGain >= PINCH_START_DISTANCE_PX && distanceGain > midTravel
    if (!bothMoved && pinchCandidate) {
      state.unmatchedMoveAt ??= now
    } else {
      state.unmatchedMoveAt = null
    }
    const confirmedPinch =
      pinchCandidate &&
      (bothMoved ||
        distanceGain >= PINCH_SINGLE_FINGER_DISTANCE_PX ||
        (state.unmatchedMoveAt !== null &&
          now - state.unmatchedMoveAt >= PINCH_SINGLE_FINGER_DELAY_MS))
    if (confirmedPinch) {
      state.mode = 'pinch'
    } else if (bothMoved && midTravel >= scrollStartSlop) {
      state.mode = 'scroll'
      const dx = mid.x - state.startMid.x
      const dy = mid.y - state.startMid.y
      state.prevMid = mid
      return { kind: 'scroll', point: mid, dx, dy }
    } else {
      return { kind: 'idle' }
    }
  }
  const prevMid = state.prevMid
  state.prevMid = mid
  if (state.mode === 'pinch') {
    const nextZoom = state.pinch ? updatePinchZoom(a, b, geometry, state.pinch) : null
    return nextZoom ? { kind: 'zoom', nextZoom } : { kind: 'idle' }
  }
  const dx = mid.x - prevMid.x
  const dy = mid.y - prevMid.y
  return dx !== 0 || dy !== 0 ? { kind: 'scroll', point: mid, dx, dy } : { kind: 'idle' }
}
