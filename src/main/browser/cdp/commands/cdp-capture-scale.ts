import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'

const Size = lazyZodSchema(() =>
  z.object({ width: z.number().positive(), height: z.number().positive() })
)

const LayoutMetrics = lazyZodSchema(() =>
  z.object({
    cssContentSize: Size,
    cssVisualViewport: z.object({
      pageX: z.number(),
      pageY: z.number(),
      clientWidth: z.number().positive(),
      clientHeight: z.number().positive(),
      scale: z.number().positive().optional(),
      zoom: z.number().positive().optional()
    }),
    // Device pixels of the drawn surface; an emulated device scale factor leaves it unchanged.
    visualViewport: z.object({ clientWidth: z.number().positive() }).optional()
  })
)

export type CaptureRect = { x: number; y: number; width: number; height: number }

/** Host window content size in DIPs; multiplied by the host display density (`surfaceDensity / zoom`) for device pixels. */
export type WindowDipSize = { width: number; height: number }

export type CaptureViewport = {
  /** The visible page area, in CSS pixels of the document. */
  viewport: CaptureRect
  contentWidth: number
  contentHeight: number
  /** `clip.scale` that keeps a viewport-sized capture within the page's real display density. */
  scale: number
  /** Image pixels one CSS pixel becomes at `scale`. */
  pixelsPerCssPixel: number
  /** Device pixels the page really draws; one capture must not ask for more. */
  surface: { width: number; height: number } | null
  /** True when the page's device pixel ratio is emulated and differs from its drawn surface. */
  emulatedDensity: boolean
  /** True when the visible viewport itself is larger than the host window's drawn surface. */
  viewportExceedsSurface: boolean
}

function normalizeWindowSurface(
  windowDipSize: WindowDipSize | null,
  surfaceDensity: number | null
): { width: number; height: number } | null {
  if (!windowDipSize || surfaceDensity === null) {
    return null
  }
  const width = Math.floor(windowDipSize.width * surfaceDensity)
  const height = Math.floor(windowDipSize.height * surfaceDensity)
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    return null
  }
  return { width, height }
}

/**
 * Chromium copies a capture out of the page's drawn surface. Asking for more pixels than that
 * surface holds (an emulated device pixel ratio above the real one, a webview guest's page beyond
 * its pane, or an emulated viewport larger than its host window) wraps the copy, so the page
 * repeats in tiles.
 */
export function readCaptureViewport(
  metrics: unknown,
  devicePixelRatio: number | null,
  windowDipSize: WindowDipSize | null = null
): CaptureViewport | null {
  const parsed = LayoutMetrics.safeParse(metrics)
  if (!parsed.success) {
    return null
  }
  const { cssContentSize, cssVisualViewport: visual, visualViewport } = parsed.data
  const pageScale = visual.scale ?? 1
  const zoom = visual.zoom ?? 1
  const surfaceDensity = visualViewport ? visualViewport.clientWidth / visual.clientWidth : null
  const ratio =
    devicePixelRatio !== null && Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
      ? devicePixelRatio
      : null
  const emulatedDensity =
    ratio !== null && surfaceDensity !== null && Math.abs(ratio - surfaceDensity) > 0.01
  const drawn =
    surfaceDensity === null
      ? null
      : {
          width: visual.clientWidth * pageScale * surfaceDensity,
          height: visual.clientHeight * pageScale * surfaceDensity
        }
  // Whole pixels: a fractional edge can round a request one row past the surface.
  const pane = drawn && { width: Math.floor(drawn.width), height: Math.floor(drawn.height) }
  const hostDisplayDensity = surfaceDensity === null ? null : surfaceDensity / zoom
  const hostWindow = normalizeWindowSurface(windowDipSize, hostDisplayDensity)
  const capped = pane && {
    width: Math.min(pane.width, hostWindow?.width ?? Infinity),
    height: Math.min(pane.height, hostWindow?.height ?? Infinity)
  }
  const surface = capped && capped.width >= 1 && capped.height >= 1 ? capped : null
  // clip.scale is multiplied by the emulated ratio (zoom excluded), so divide it back out.
  const scale =
    emulatedDensity && ratio !== null && drawn && pane && pane.width >= 1 && pane.height >= 1
      ? ((drawn.width / visual.clientWidth) *
          zoom *
          Math.min(pane.width / drawn.width, pane.height / drawn.height)) /
        ratio
      : 1
  const drawnRatio = ratio ?? surfaceDensity ?? 1
  const viewportExceedsSurface =
    surface !== null &&
    pane !== null &&
    (pane.width > surface.width || pane.height > surface.height)
  return {
    viewport: {
      x: visual.pageX,
      y: visual.pageY,
      width: visual.clientWidth,
      height: visual.clientHeight
    },
    contentWidth: Math.ceil(cssContentSize.width),
    contentHeight: Math.ceil(cssContentSize.height),
    scale,
    pixelsPerCssPixel: (scale * drawnRatio) / zoom,
    surface,
    emulatedDensity,
    viewportExceedsSurface
  }
}
