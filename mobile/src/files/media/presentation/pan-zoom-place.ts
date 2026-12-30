import {
  type PanZoomInsets,
  type PanZoomPoint,
  type PanZoomSize,
  type PanZoomView,
  containPanZoomView,
  getFittedPanZoomView,
  getPanZoomViewOffset
} from '../../../../../src/shared/document-preview/pan-zoom-view'
import { EDGE_GIVE } from './pan-zoom-motion'

export type PanZoomGeometry = {
  content: PanZoomSize
  viewport: PanZoomSize
  fitScale: number
  insets?: PanZoomInsets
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

/** The view for an image drawn at `place`, and the rest as pull. */
export function shownAt(place: PanZoomPlace, g: PanZoomGeometry): PanZoomShown {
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
  return { view, pull: { x: place.x - inside.x, y: place.y - inside.y } }
}

/** One finger's drag: free inside the edges, held back past them. */
export function draggedBy(
  { view, pull }: PanZoomShown,
  delta: PanZoomPoint,
  g: PanZoomGeometry
): PanZoomShown {
  const from = placeOf({ view, pull: { x: pull.x / EDGE_GIVE, y: pull.y / EDGE_GIVE } }, g)
  const next = shownAt({ ...from, x: from.x + delta.x, y: from.y + delta.y }, g)
  return { view: next.view, pull: { x: next.pull.x * EDGE_GIVE, y: next.pull.y * EDGE_GIVE } }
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
