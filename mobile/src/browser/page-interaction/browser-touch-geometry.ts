import type { BrowserScreencastFrameMetadata } from '../screencast/browser-screencast-protocol'

export type BrowserTouchLayout = {
  width: number
  height: number
}

export type BrowserPoint = {
  x: number
  y: number
}

export type BrowserFrameGeometry = {
  sourceWidth: number
  sourceHeight: number
  viewportWidth: number
  viewportHeight: number
  renderedWidth: number
  renderedHeight: number
  offsetX: number
  offsetY: number
  scale: number
  // Convert frame device pixels to page CSS pixels: no-meta mobile page scales Chromium’s 980px layout into phone viewport; web mode has scale 1.
  pageScale: number
}

export type BrowserZoomState = {
  scale: number
  offsetX: number
  offsetY: number
}

export function computeBrowserFrameGeometry(
  layout: BrowserTouchLayout | null,
  metadata: BrowserScreencastFrameMetadata | null
): BrowserFrameGeometry | null {
  if (!layout || layout.width <= 0 || layout.height <= 0) {
    return null
  }
  const sourceWidth = getPositiveFiniteNumber(metadata?.deviceWidth) ?? layout.width
  const sourceHeight = getPositiveFiniteNumber(metadata?.deviceHeight) ?? layout.height
  const scale = Math.min(layout.width / sourceWidth, layout.height / sourceHeight)
  if (!Number.isFinite(scale) || scale <= 0) {
    return null
  }
  const renderedWidth = sourceWidth * scale
  const renderedHeight = sourceHeight * scale
  return {
    // Page zoom shrinks the CSS viewport like pinch does, without changing the painted size.
    pageScale:
      (getPositiveFiniteNumber(metadata?.pageScaleFactor) ?? 1) *
      (getPositiveFiniteNumber(metadata?.zoomFactor) ?? 1),
    sourceWidth,
    sourceHeight,
    viewportWidth: layout.width,
    viewportHeight: layout.height,
    renderedWidth,
    renderedHeight,
    offsetX: (layout.width - renderedWidth) / 2,
    offsetY: (layout.height - renderedHeight) / 2,
    scale
  }
}

export type BrowserTouchAnchor = { point: BrowserPoint; geometry: BrowserFrameGeometry }

// Stay over the first scroller, even if the finger crosses a sticky header.
export function latchBrowserTouchAnchor(
  current: BrowserTouchAnchor | null,
  point: BrowserPoint,
  geometry: BrowserFrameGeometry | null
): BrowserTouchAnchor | null {
  if (current?.geometry === geometry) {
    return current
  }
  if (
    !geometry ||
    point.x < geometry.offsetX ||
    point.x > geometry.offsetX + geometry.renderedWidth ||
    point.y < geometry.offsetY ||
    point.y > geometry.offsetY + geometry.renderedHeight
  ) {
    return null
  }
  return { point, geometry }
}

export function mapScreenToBrowserPoint(
  x: number,
  y: number,
  layout: BrowserTouchLayout | null,
  metadata: BrowserScreencastFrameMetadata | null,
  zoom: BrowserZoomState,
  options?: { clampToFrame?: boolean }
): BrowserPoint | null {
  const geometry = computeBrowserFrameGeometry(layout, metadata)
  if (!geometry || zoom.scale <= 0) {
    return null
  }
  const frameCenterX = geometry.offsetX + geometry.renderedWidth / 2 + zoom.offsetX
  const frameCenterY = geometry.offsetY + geometry.renderedHeight / 2 + zoom.offsetY
  const rawLocalX = (x - frameCenterX) / zoom.scale + geometry.renderedWidth / 2
  const rawLocalY = (y - frameCenterY) / zoom.scale + geometry.renderedHeight / 2
  const outsideFrame =
    rawLocalX < 0 ||
    rawLocalY < 0 ||
    rawLocalX > geometry.renderedWidth ||
    rawLocalY > geometry.renderedHeight
  if (outsideFrame && !options?.clampToFrame) {
    return null
  }
  const localX = clamp(rawLocalX, 0, geometry.renderedWidth)
  const localY = clamp(rawLocalY, 0, geometry.renderedHeight)
  // CDP input uses viewport CSS coordinates; clamped wheel anchors stay strictly inside exclusive upper bounds.
  const maxX = geometry.sourceWidth / geometry.pageScale
  const maxY = geometry.sourceHeight / geometry.pageScale
  const clampMaxX = options?.clampToFrame ? Math.max(0, Math.floor(maxX) - 1) : maxX
  const clampMaxY = options?.clampToFrame ? Math.max(0, Math.floor(maxY) - 1) : maxY
  return {
    x: clamp(Math.round((localX / geometry.renderedWidth) * maxX), 0, clampMaxX),
    y: clamp(Math.round((localY / geometry.renderedHeight) * maxY), 0, clampMaxY)
  }
}

/** A scroll the page should receive, in its own CSS pixels, the way a wheel reports one. */
export type BrowserWheelDelta = { dx: number; dy: number }

// Compose frame-to-pane fit, pinch zoom and page scale for every screen delta; omitting last factor produced only 41% scroll on no-meta page. Return null if unreadable.
export function browserScreenToPageCssScale(
  geometry: BrowserFrameGeometry | null,
  zoomScale: number
): number | null {
  const scale = geometry === null ? zoomScale : geometry.scale * zoomScale * geometry.pageScale
  return Number.isFinite(scale) && scale > 0 ? scale : null
}

/** Accumulate screen-space gesture deltas in page CSS pixels, returning whole scroll pixels and fractional remainder. */
export function accumulateBrowserWheelDelta(
  screenDx: number,
  screenDy: number,
  remainder: BrowserWheelDelta,
  geometry: BrowserFrameGeometry | null,
  zoomScale: number
): { delta: BrowserWheelDelta; remainder: BrowserWheelDelta; scale: number } {
  const scale = browserScreenToPageCssScale(geometry, zoomScale) ?? 1
  const totalDx = remainder.dx + -screenDx / scale
  const totalDy = remainder.dy + -screenDy / scale
  const dx = Math.trunc(totalDx) || 0
  const dy = Math.trunc(totalDy) || 0
  return {
    scale,
    delta: { dx, dy },
    remainder: { dx: totalDx - dx, dy: totalDy - dy }
  }
}

export function computeBrowserTouchClickRadiusCss(
  layout: BrowserTouchLayout | null,
  metadata: BrowserScreencastFrameMetadata | null,
  zoom: BrowserZoomState,
  touchRadiusDip: number
): number {
  const geometry = computeBrowserFrameGeometry(layout, metadata)
  const scale = browserScreenToPageCssScale(geometry, zoom.scale)
  if (scale === null) {
    return 10
  }
  // Convert finger-sized screen radius back to CSS pixels so pixel-exact CDP taps can hit tiny links.
  return clamp(Math.round(touchRadiusDip / scale), 6, 48)
}

export function clampBrowserZoomState(
  next: BrowserZoomState,
  geometry: BrowserFrameGeometry,
  minZoom: number,
  maxZoom: number
): BrowserZoomState {
  const scale = clamp(next.scale, minZoom, maxZoom)
  if (scale <= minZoom + 0.01) {
    return { scale: minZoom, offsetX: 0, offsetY: 0 }
  }
  const maxOffsetX = Math.max(0, (geometry.renderedWidth * scale - geometry.viewportWidth) / 2)
  const maxOffsetY = Math.max(0, (geometry.renderedHeight * scale - geometry.viewportHeight) / 2)
  return {
    scale,
    offsetX: clamp(next.offsetX, -maxOffsetX, maxOffsetX),
    offsetY: clamp(next.offsetY, -maxOffsetY, maxOffsetY)
  }
}

/** Pan a zoomed frame and return any edge-clamped remainder so drags continue scrolling the page. */
export function panBrowserZoomWithOverflow(
  zoom: BrowserZoomState,
  deltaX: number,
  deltaY: number,
  geometry: BrowserFrameGeometry,
  minZoom: number,
  maxZoom: number
): { nextZoom: BrowserZoomState; changed: boolean; overflowX: number; overflowY: number } {
  // Clamp stale pre-resize offsets first so resize corrections never leak into wheel overflow.
  const clampedZoom = clampBrowserZoomState(zoom, geometry, minZoom, maxZoom)
  const nextZoom = clampBrowserZoomState(
    {
      scale: clampedZoom.scale,
      offsetX: clampedZoom.offsetX + deltaX,
      offsetY: clampedZoom.offsetY + deltaY
    },
    geometry,
    minZoom,
    maxZoom
  )
  const consumedX = nextZoom.offsetX - clampedZoom.offsetX
  const consumedY = nextZoom.offsetY - clampedZoom.offsetY
  return {
    nextZoom,
    changed: nextZoom.offsetX !== zoom.offsetX || nextZoom.offsetY !== zoom.offsetY,
    overflowX: deltaX - consumedX,
    overflowY: deltaY - consumedY
  }
}

function getPositiveFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}
