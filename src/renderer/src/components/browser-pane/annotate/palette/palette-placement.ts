/** Pure placement math for the annotate palette; both axes share it. */
import type { CSSProperties } from 'react'
import type { AnnotatePalettePosition } from './annotate-palette-position-store'

/** Where the palette sits, and the sizes and inputs that placement was derived for. */
export type PaletteLayout = {
  boundsWidth: number
  boundsHeight: number
  paletteWidth: number
  paletteHeight: number
  left: number
  top: number
  /** The saved position, top limit, and extra bottom clearance this layout was derived for. */
  x: number
  y: number
  topMin: number
  bottomClearance?: number
}

export function samePaletteLayout(a: PaletteLayout, b: PaletteLayout): boolean {
  return (
    a.boundsWidth === b.boundsWidth &&
    a.boundsHeight === b.boundsHeight &&
    a.paletteWidth === b.paletteWidth &&
    a.paletteHeight === b.paletteHeight &&
    a.left === b.left &&
    a.top === b.top &&
    a.x === b.x &&
    a.y === b.y &&
    a.topMin === b.topMin &&
    (a.bottomClearance ?? 0) === (b.bottomClearance ?? 0)
  )
}

/** Gap kept between the palette and every edge of the page. */
export const PALETTE_EDGE_INSET_PX = 8
/** Gap under the palette at its lowest (its default spot), so it floats clear of the page's bottom edge. */
export const PALETTE_BOTTOM_INSET_PX = 20
const PALETTE_HINT_GAP_PX = 8
export const PALETTE_TOOLTIP_OFFSET_PX = 6
/** Inner trigger inset (p-1 + border = 5px) plus ~5px tooltip arrow and breathing gap above the hint pill. */
const PALETTE_TOOLTIP_HINT_EXTRA_PX = 12
/** A one-line hint's height, until the rendered hint is measured. */
export const PALETTE_HINT_LINE_PX = 24
/** Releasing this close to the horizontal centre (as a fraction of travel) snaps back to centre. */
const PALETTE_CENTRE_SNAP = 0.04

/**
 * Offset in px along one axis for a 0–1 fraction of the free travel.
 * Both axes measure travel inset from both edges, so a saved fraction means the same spot in any pane size.
 * Travel starts at `min`: under an open find bar 0 is just below it, so the top stays the top when find closes.
 */
export function paletteOffsetForRatio(
  ratio: number,
  boundsSize: number,
  paletteSize: number,
  min: number = PALETTE_EDGE_INSET_PX
): number {
  const travel = Math.max(0, boundsSize - paletteSize - PALETTE_EDGE_INSET_PX - min)
  return min + travel * Math.min(1, Math.max(0, ratio))
}

/** Inverse of paletteOffsetForRatio; with no travel the fraction is meaningless, so keep `fallback`. */
export function paletteRatioForOffset(
  offset: number,
  boundsSize: number,
  paletteSize: number,
  fallback: number,
  min: number = PALETTE_EDGE_INSET_PX
): number {
  const travel = boundsSize - paletteSize - PALETTE_EDGE_INSET_PX - min
  if (travel <= 0) {
    return fallback
  }
  return Math.min(1, Math.max(0, (offset - min) / travel))
}

export function paletteCanMoveY(
  boundsHeight: number,
  paletteHeight: number,
  topMin: number,
  bottomClearance: number = 0
): boolean {
  return (
    boundsHeight - Math.max(0, bottomClearance) - paletteHeight - PALETTE_EDGE_INSET_PX - topMin > 0
  )
}

/**
 * Inverse of vertical placement: saves `1` only at a bottom-clearance ceiling, preserves `fallback`
 * when clearance leaves no vertical travel, and otherwise uses full `boundsHeight` so releasing above
 * the ceiling never jumps on the next layout pass.
 */
export function paletteVerticalRatioForTop(
  top: number,
  boundsHeight: number,
  paletteHeight: number,
  fallback: number,
  topMin: number,
  bottomClearance: number = 0
): number {
  if (!paletteCanMoveY(boundsHeight, paletteHeight, topMin, bottomClearance)) {
    return fallback
  }
  if (wasClampedAtBottomCeiling(top, boundsHeight, paletteHeight, topMin, bottomClearance)) {
    return 1
  }
  return paletteRatioForOffset(top, boundsHeight, paletteHeight, fallback, topMin)
}

/** Fractions the palette shows at now, matching vertical clamping against any bottom clearance. */
export function paletteShownPosition(layout: PaletteLayout): AnnotatePalettePosition {
  return {
    x: paletteRatioForOffset(layout.left, layout.boundsWidth, layout.paletteWidth, layout.x),
    y: paletteVerticalRatioForTop(
      layout.top,
      layout.boundsHeight,
      layout.paletteHeight,
      layout.y,
      layout.topMin,
      layout.bottomClearance ?? 0
    )
  }
}

export function paletteMaxTop(
  boundsHeight: number,
  paletteHeight: number,
  topMin: number,
  bottomClearance: number = 0
): number {
  return Math.max(
    topMin,
    boundsHeight - paletteHeight - PALETTE_EDGE_INSET_PX - Math.max(0, bottomClearance)
  )
}

/**
 * Keeps the palette inside the bounds along one axis, never above `min` (the find bar can raise the top one).
 * A palette larger than its bounds pins to `min`.
 */
export function clampPaletteOffset(
  offset: number,
  boundsSize: number,
  paletteSize: number,
  min: number = PALETTE_EDGE_INSET_PX
): number {
  const max = Math.max(min, boundsSize - paletteSize - PALETTE_EDGE_INSET_PX)
  return Math.min(max, Math.max(min, offset))
}

export function snapPaletteRatio(ratio: number): number {
  return Math.abs(ratio - 0.5) < PALETTE_CENTRE_SNAP ? 0.5 : ratio
}

/** Screen-reader value for one axis of the grip. */
export function paletteRatioPercent(ratio: number): number {
  return Math.round(Math.min(1, Math.max(0, ratio)) * 100)
}

/**
 * The hint sits under the palette, or above it near the page's bottom where there's no room under it.
 * Measured height: at the last fit level a row can wrap and make the palette taller than one line.
 * `hintHeight` is the rendered hint's (a wrapped hint is taller). It centres under a centred palette and
 * otherwise lines up with the palette's edge on its saved side, never running past the page's far edge.
 */
export function paletteHintPlacement(
  layout: PaletteLayout,
  hintHeight: number = PALETTE_HINT_LINE_PX
): CSSProperties {
  const { left, top, paletteHeight, paletteWidth, boundsWidth } = layout
  const vertical =
    layout.boundsHeight - (layout.bottomClearance ?? 0) - top - paletteHeight <
    hintHeight + PALETTE_HINT_GAP_PX * 2
      ? { bottom: `calc(100% - ${top - PALETTE_HINT_GAP_PX}px)` }
      : { top: top + paletteHeight + PALETTE_HINT_GAP_PX }
  if (layout.x === 0.5) {
    const centre = left + paletteWidth / 2
    const half = Math.max(0, Math.min(centre, boundsWidth - centre) - PALETTE_EDGE_INSET_PX)
    // max-content: shrink-to-fit would size it from its centre to the page's edge and wrap early.
    return {
      ...vertical,
      left: centre,
      transform: 'translateX(-50%)',
      width: 'max-content',
      maxWidth: half * 2
    }
  }
  if (layout.x > 0.5) {
    const right = Math.max(0, boundsWidth - left - paletteWidth)
    return { ...vertical, right, maxWidth: `calc(100% - ${right + PALETTE_EDGE_INSET_PX}px)` }
  }
  return { ...vertical, left, maxWidth: `calc(100% - ${left + PALETTE_EDGE_INSET_PX}px)` }
}

/** Tooltip distance from the palette: past the hint and arrow when it sits on their side, so they never cover it. */
export function paletteTooltipOffset(
  showHint: boolean,
  hintPlacement: CSSProperties,
  hintHeight: number,
  side: 'top' | 'bottom'
): number {
  const hintOnSide = showHint && 'bottom' in hintPlacement === (side === 'top')
  return (
    PALETTE_TOOLTIP_OFFSET_PX +
    (hintOnSide ? hintHeight + PALETTE_HINT_GAP_PX + PALETTE_TOOLTIP_HINT_EXTRA_PX : 0)
  )
}

function wasClampedAtBottomCeiling(
  top: number,
  boundsHeight: number,
  paletteHeight: number,
  topMin: number,
  bottomClearance: number
): boolean {
  if (bottomClearance <= 0) {
    return false
  }
  return top >= paletteMaxTop(boundsHeight, paletteHeight, topMin, bottomClearance) - 0.5
}

/**
 * The layout for a fresh measurement. A bounds resize, a new saved position or a new top limit re-derives that axis
 * from the saved fraction. Extra bottom clearance acts as a clamp ceiling so mid-page palettes never bounce when
 * a bottom status bubble toggles.
 */
export function paletteMeasuredLayout(
  prev: PaletteLayout | null,
  sizes: Pick<PaletteLayout, 'boundsWidth' | 'boundsHeight' | 'paletteWidth' | 'paletteHeight'>,
  saved: AnnotatePalettePosition,
  topMin: number,
  bottomClearance: number = 0
): PaletteLayout {
  const { boundsWidth, boundsHeight, paletteWidth, paletteHeight } = sizes
  const { x, y } = saved
  const keepLeft =
    prev !== null &&
    prev.boundsWidth === boundsWidth &&
    prev.x === x &&
    prev.boundsWidth - prev.paletteWidth - PALETTE_EDGE_INSET_PX * 2 > 0
  const left = clampPaletteOffset(
    keepLeft
      ? prev.left + Math.min(1, Math.max(0, x)) * (prev.paletteWidth - paletteWidth)
      : paletteOffsetForRatio(x, boundsWidth, paletteWidth),
    boundsWidth,
    paletteWidth
  )
  const prevClearance = prev?.bottomClearance ?? 0
  const clearanceDroppedWhileClamped =
    prev !== null &&
    bottomClearance < prevClearance &&
    wasClampedAtBottomCeiling(
      prev.top,
      prev.boundsHeight,
      prev.paletteHeight,
      prev.topMin,
      prevClearance
    )
  const keepTop =
    prev !== null &&
    prev.boundsHeight === boundsHeight &&
    prev.y === y &&
    prev.topMin === topMin &&
    !clearanceDroppedWhileClamped
  const baseTop = keepTop ? prev.top : paletteOffsetForRatio(y, boundsHeight, paletteHeight, topMin)
  const top = clampPaletteOffset(baseTop, boundsHeight - bottomClearance, paletteHeight, topMin)
  const next: PaletteLayout = { ...sizes, left, top, x, y, topMin, bottomClearance }
  return prev && samePaletteLayout(prev, next) ? prev : next
}

/** Re-places the palette at its saved position; `axis` limits it to the one a grip key moved. */
export function paletteReanchor(
  layout: PaletteLayout,
  saved: AnnotatePalettePosition,
  topMin: number,
  axis?: 'x' | 'y'
): PaletteLayout {
  const { boundsWidth, boundsHeight, paletteWidth, paletteHeight } = layout
  const clearance = layout.bottomClearance ?? 0
  return {
    ...layout,
    left: axis === 'y' ? layout.left : paletteOffsetForRatio(saved.x, boundsWidth, paletteWidth),
    top:
      axis === 'x'
        ? layout.top
        : clampPaletteOffset(
            paletteOffsetForRatio(saved.y, boundsHeight, paletteHeight, topMin),
            boundsHeight - clearance,
            paletteHeight,
            topMin
          ),
    topMin
  }
}
