import {
  type PanZoomInsets,
  type PanZoomPoint,
  type PanZoomSize,
  type PanZoomView,
  containPanZoomView,
  getFittedPanZoomView,
  getPanZoomViewOffset,
  zoomViewAt
} from '#shared/document-preview/pan-zoom-view'
import { EDGE_GIVE } from './pan-zoom-motion'

export type PanZoomGeometry = {
  content: PanZoomSize
  viewport: PanZoomSize
  fitScale: number
  insets?: PanZoomInsets
  /** Replaces the zoom limit that follows from the fit. */
  maxZoom?: number
}
/** `view` stays inside its edges (null is the fitted view, which follows the screen through rotation); `pull` is how far a finger or a bounce holds the image out of it. */
export type PanZoomShown = { view: PanZoomView | null; pull: PanZoomPoint }
/** The image's transform: its top left corner in the viewport, and its size against fit. */
export type PanZoomPlace = PanZoomPoint & { zoom: number }
export const AT_REST: PanZoomPoint = { x: 0, y: 0 }
export const FITTED: PanZoomShown = { view: null, pull: AT_REST }

// Rotation can leave a panned view past the new edges, and insets move the fitted one, so contain against the current geometry.
export function containedView(view: PanZoomView | null, g: PanZoomGeometry): PanZoomView {
  return containPanZoomView(view ?? getFittedPanZoomView(g.content), g)
}

export function placeOf({ view, pull }: PanZoomShown, g: PanZoomGeometry): PanZoomPlace {
  const contained = containedView(view, g)
  const { x, y } = getPanZoomViewOffset(contained, g.viewport, g.fitScale * contained.zoom)
  return { zoom: contained.zoom, x: x + pull.x, y: y + pull.y }
}

/** The view for an image drawn at `place`, and the rest as pull. `from` is the view it had before. */
export function shownAt(
  place: PanZoomPlace,
  g: PanZoomGeometry,
  from: PanZoomView | null
): PanZoomShown {
  const scale = g.fitScale * place.zoom
  const view = containedView(
    {
      zoom: place.zoom,
      center: {
        x: (g.viewport.width / 2 - place.x) / scale,
        y: (g.viewport.height / 2 - place.y) / scale
      }
    },
    g
  )
  const inside = getPanZoomViewOffset(view, g.viewport, scale)
  const fitted = containedView(null, g)
  // A touch with nowhere to go leaves the image fitted, so it still is when the content grows.
  const untouched =
    !from &&
    view.zoom === fitted.zoom &&
    view.center.x === fitted.center.x &&
    view.center.y === fitted.center.y
  return {
    view: untouched ? null : view,
    pull: { x: place.x - inside.x, y: place.y - inside.y }
  }
}

/** What to show once the content has a new size: the same place at the same size on screen, or the new fit for a fitted image. */
export function resizedFrom(
  { view, pull }: PanZoomShown,
  before: PanZoomGeometry,
  g: PanZoomGeometry
): PanZoomShown {
  // Not by its zoom: an earlier resize can bring a view the reader zoomed to exactly the fit.
  if (!view) {
    return { view, pull }
  }
  // An earlier shrink can leave the view past the edges, so carry over the place that was on screen.
  const contained = containedView(view, before)
  // Zoom is relative to the fit, which the new size changes.
  return { view: { ...contained, zoom: (contained.zoom * before.fitScale) / g.fitScale }, pull }
}

/** One finger's drag: free inside the edges, held back past them. */
export function draggedBy(
  { view, pull }: PanZoomShown,
  delta: PanZoomPoint,
  g: PanZoomGeometry
): PanZoomShown {
  const from = placeOf({ view, pull: { x: pull.x / EDGE_GIVE, y: pull.y / EDGE_GIVE } }, g)
  const next = shownAt({ ...from, x: from.x + delta.x, y: from.y + delta.y }, g, view)
  return { view: next.view, pull: { x: next.pull.x * EDGE_GIVE, y: next.pull.y * EDGE_GIVE } }
}

export type PanZoomPinch = { mid: PanZoomPoint; distance: number }

export function pinchOf(points: PanZoomPoint[]): PanZoomPinch {
  const [a, b] = points
  return {
    mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
  }
}

/** Zooms by the spread, and carries what was under the old midpoint to the new one. */
export function pinchedBy(
  { view, pull }: PanZoomShown,
  from: PanZoomPinch,
  to: PanZoomPinch,
  g: PanZoomGeometry
): PanZoomShown {
  const current = containedView(view, g)
  // The view is drawn `pull` away from itself.
  const inView = ({ mid }: PanZoomPinch) => ({ x: mid.x - pull.x, y: mid.y - pull.y })
  return {
    view: zoomViewAt({
      ...g,
      view: current,
      nextZoom: current.zoom * (to.distance / from.distance),
      anchor: inView(from),
      target: inView(to),
      contain: true
    }),
    pull
  }
}

/** Where the image's corner can rest at this zoom. */
export function restingRange(
  zoom: number,
  g: PanZoomGeometry
): { min: PanZoomPoint; max: PanZoomPoint } {
  const corner = (center: number) =>
    getPanZoomViewOffset(
      containedView({ zoom, center: { x: center, y: center } }, g),
      g.viewport,
      g.fitScale * zoom
    )
  return { min: corner(Infinity), max: corner(-Infinity) }
}

export function transformOf({ x, y, zoom }: PanZoomPlace): string {
  return `translate(${x}px, ${y}px) scale(${zoom})`
}
