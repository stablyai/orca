/** Pure drag-rest, key-move, and measurement math for the annotate palette. */
import type { AnnotatePalettePosition } from './annotate-palette-position-store'
import {
  PALETTE_BOTTOM_INSET_PX,
  PALETTE_EDGE_INSET_PX,
  clampPaletteOffset,
  paletteCanMoveY,
  paletteMaxTop,
  paletteOffsetForRatio,
  paletteRatioForOffset,
  paletteVerticalRatioForTop,
  snapPaletteRatio,
  type PaletteLayout
} from './palette-placement'

const KEY_STEP = 0.05
const KEY_STEP_LARGE = 0.25

export type PaletteSizes = Pick<
  PaletteLayout,
  'boundsWidth' | 'boundsHeight' | 'paletteWidth' | 'paletteHeight'
>

export function measurePaletteSizes(bounds: HTMLElement, palette: HTMLElement): PaletteSizes {
  return {
    boundsWidth: bounds.clientWidth,
    // Shortened so every vertical limit keeps the larger bottom gap; the hint above it still has room.
    boundsHeight: Math.max(
      0,
      bounds.clientHeight - (PALETTE_BOTTOM_INSET_PX - PALETTE_EDGE_INSET_PX)
    ),
    paletteWidth: palette.offsetWidth,
    paletteHeight: palette.offsetHeight
  }
}

export function paletteBottomClearance(bottomInset: number): number {
  return Math.max(0, bottomInset - PALETTE_BOTTOM_INSET_PX)
}

/** The drag's limits from the measured find-bar top and bubble inset, for state and release alike. */
export function paletteDragLimits(
  minTop: number,
  bottomInset: number
): { topMin: number; bottomClearance: number } {
  return {
    topMin: Math.max(PALETTE_EDGE_INSET_PX, minTop),
    bottomClearance: paletteBottomClearance(bottomInset)
  }
}

export function samePaletteSizes(a: PaletteSizes, b: PaletteSizes): boolean {
  return (
    a.boundsWidth === b.boundsWidth &&
    a.boundsHeight === b.boundsHeight &&
    a.paletteWidth === b.paletteWidth &&
    a.paletteHeight === b.paletteHeight
  )
}

/** The sizes a drag was measured against, where it started, and the saved position it started from. */
export type PaletteDragStart = {
  boundsWidth: number
  boundsHeight: number
  paletteWidth: number
  paletteHeight: number
  left: number
  top: number
  topMin: number
  bottomClearance?: number
  saved: AnnotatePalettePosition
}

/**
 * Where a drag comes to rest and what it saves. `released` is null for a cancelled drag; on each axis it holds the
 * pointer's unclamped end (null where the pointer didn't move), clamped here against the limits current at release.
 */
export function paletteDragRest(
  start: PaletteDragStart,
  released: { left: number | null; top: number | null } | null,
  topMin: number,
  bottomClearance: number = start.bottomClearance ?? 0
): { left: number; top: number; save: AnnotatePalettePosition | null; snapped: boolean } {
  const { boundsWidth, boundsHeight, paletteWidth, paletteHeight, saved } = start
  const effectiveHeight = boundsHeight - bottomClearance
  const canMoveX = boundsWidth - paletteWidth - PALETTE_EDGE_INSET_PX * 2 > 0
  const canMoveY = paletteCanMoveY(boundsHeight, paletteHeight, topMin, bottomClearance)
  const rawLeft = canMoveX ? (released?.left ?? null) : null
  const releasedLeft =
    rawLeft === null ? null : clampPaletteOffset(rawLeft, boundsWidth, paletteWidth)
  const releasedTop = canMoveY ? (released?.top ?? null) : null
  const rawX =
    releasedLeft === null
      ? saved.x
      : paletteRatioForOffset(releasedLeft, boundsWidth, paletteWidth, saved.x)
  const x = releasedLeft === null ? saved.x : snapPaletteRatio(rawX)
  const left =
    releasedLeft === null
      ? start.left
      : x === rawX
        ? releasedLeft
        : paletteOffsetForRatio(x, boundsWidth, paletteWidth)
  const startClearance = start.bottomClearance ?? 0
  const startMaxTop = paletteMaxTop(boundsHeight, paletteHeight, start.topMin, startClearance)
  const clearanceDroppedWhileClamped =
    startClearance > 0 && bottomClearance < startClearance && start.top >= startMaxTop - 0.5
  const top =
    releasedTop !== null
      ? clampPaletteOffset(releasedTop, effectiveHeight, paletteHeight, topMin)
      : topMin === start.topMin && !clearanceDroppedWhileClamped
        ? clampPaletteOffset(start.top, effectiveHeight, paletteHeight, topMin)
        : clampPaletteOffset(
            paletteOffsetForRatio(saved.y, boundsHeight, paletteHeight, topMin),
            effectiveHeight,
            paletteHeight,
            topMin
          )
  const y =
    releasedTop === null
      ? saved.y
      : paletteVerticalRatioForTop(
          top,
          boundsHeight,
          paletteHeight,
          saved.y,
          topMin,
          bottomClearance
        )
  const moved = releasedLeft !== null || releasedTop !== null
  return { left, top, save: moved ? { x, y } : null, snapped: x !== rawX }
}

/**
 * Where a grip key moves the palette: the moved axis steps from where it shows now, the other keeps its saved
 * value. `moves` is false for a key against the edge. Null for keys that don't move it that way.
 */
export function paletteKeyMove(
  key: string,
  large: boolean,
  shown: AnnotatePalettePosition,
  saved: AnnotatePalettePosition,
  canMoveX: boolean,
  canMoveY: boolean
): { next: AnnotatePalettePosition; axis: 'x' | 'y'; moves: boolean } | null {
  const step = large ? KEY_STEP_LARGE : KEY_STEP
  let next: AnnotatePalettePosition | null = null
  if (canMoveX && (key === 'ArrowLeft' || key === 'ArrowRight')) {
    next = { x: key === 'ArrowLeft' ? shown.x - step : shown.x + step, y: saved.y }
  } else if (canMoveY && (key === 'ArrowUp' || key === 'ArrowDown')) {
    next = { x: saved.x, y: key === 'ArrowUp' ? shown.y - step : shown.y + step }
  } else if (canMoveX && (key === 'Home' || key === 'End')) {
    next = { x: key === 'Home' ? 0 : 1, y: saved.y }
  }
  if (next === null) {
    return null
  }
  const axis = key === 'ArrowUp' || key === 'ArrowDown' ? 'y' : 'x'
  return { next, axis, moves: Math.min(1, Math.max(0, next[axis])) !== shown[axis] }
}
