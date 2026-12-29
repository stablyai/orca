import type { WebContents } from 'electron'
import { screencastViewportScale } from './browser-screencast-viewport-fit'
import type { BrowserScreencastFrameMetadata } from '#shared/browser/screencast/browser-screencast-protocol'
import type { BrowserScreencastViewport } from './browser-screencast-stream-types'

export type BrowserScreencastGuestViewSize = {
  width: number
  height: number
}

const DPR_RELATIVE_EPSILON = 1e-6

// Match normalizeScreencastViewport's minimum dimensions.
const MIN_VIEWPORT_WIDTH = 320
const MIN_VIEWPORT_HEIGHT = 240

export function screencastHostViewportScale(
  viewport: BrowserScreencastViewport,
  hostDeviceScaleFactor = 1
): number {
  if (viewport.viewportWidth === undefined || viewport.viewportHeight === undefined) {
    return 1
  }
  return (
    ((viewport.deviceScaleFactor ?? 1) * screencastViewportScale(viewport)) / hostDeviceScaleFactor
  )
}

export function screencastHostViewportSize(
  viewport: BrowserScreencastViewport,
  hostDeviceScaleFactor = 1
): BrowserScreencastGuestViewSize | null {
  if (viewport.viewportWidth === undefined || viewport.viewportHeight === undefined) {
    return null
  }
  const scale = screencastHostViewportScale(viewport, hostDeviceScaleFactor)
  return {
    width: hostDipExtent(viewport.viewportWidth, scale),
    height: hostDipExtent(viewport.viewportHeight, scale)
  }
}

// Webview compositors stay bounded by their embedder even after Emulation.setVisibleSize.
// Emulating a larger viewport crops the layout; offscreen BrowserWindows can grow instead.
export function isEmbedderSizedScreencastGuest(webContents: Pick<WebContents, 'getType'>): boolean {
  return typeof webContents.getType === 'function' && webContents.getType() === 'webview'
}

/** Webview frame dimensions reveal the embedder size regardless of viewport emulation. */
export function readScreencastGuestViewSize(
  metadata: BrowserScreencastFrameMetadata,
  hostViewportScale = 1,
  appliedViewport?: BrowserScreencastViewport
): BrowserScreencastGuestViewSize | null {
  const width = metadata.deviceWidth
  const height = metadata.deviceHeight
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 1 ||
    height < 1
  ) {
    return null
  }
  // Floor fractional bounds so the guest is never asked to paint an unavailable pixel row.
  return {
    width: readCssSize(width, hostViewportScale, appliedViewport?.viewportWidth),
    height: readCssSize(height, hostViewportScale, appliedViewport?.viewportHeight)
  }
}

// Clamp to guest bounds while preserving the runtime viewport floor.
export function clampScreencastViewportToGuestView(
  requested: BrowserScreencastViewport,
  view: BrowserScreencastGuestViewSize | null
): BrowserScreencastViewport {
  const { viewportWidth, viewportHeight } = requested
  if (!view || viewportWidth === undefined || viewportHeight === undefined) {
    return { ...requested }
  }
  return {
    ...requested,
    viewportWidth: Math.min(viewportWidth, Math.max(MIN_VIEWPORT_WIDTH, view.width)),
    viewportHeight: Math.min(viewportHeight, Math.max(MIN_VIEWPORT_HEIGHT, view.height))
  }
}

function hostDipExtent(css: number, scale: number): number {
  const dips = css * scale
  // Chromium reports DPR with float precision; don't round its noise up to another DIP.
  return Math.ceil(dips - dips * DPR_RELATIVE_EPSILON)
}

function readCssSize(dips: number, scale: number, applied?: number): number {
  // CDP reports fractional DIPs after compositor pixels have been rounded.
  if (applied !== undefined && Math.abs(dips - hostDipExtent(applied, scale)) < 1) {
    return applied
  }
  const css = dips / scale
  return Math.floor(css + css * DPR_RELATIVE_EPSILON)
}

export function viewportsEqual(
  a: BrowserScreencastViewport,
  b: BrowserScreencastViewport
): boolean {
  return (
    a.viewportWidth === b.viewportWidth &&
    a.viewportHeight === b.viewportHeight &&
    a.deviceScaleFactor === b.deviceScaleFactor &&
    a.mobile === b.mobile &&
    a.fitMobileViewport === b.fitMobileViewport
  )
}
