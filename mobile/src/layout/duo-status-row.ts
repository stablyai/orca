import type { ReservedRect } from '../../modules/orca-reserved-regions/src'
import { spacing } from '../theme/mobile-theme'
import type { SideRailStrip } from './side-rail-strip'

/** iOS minimum control. Jump arrows draw it outright; the rail back button uses 36pt with hitSlop. */
export const DUO_RAIL_CONTROL_SIZE = 44
/** Compact rail back button, matching the 36pt header button (NavBarButton adds 4pt hitSlop for a 44pt target). */
export const DUO_RAIL_BACK_SIZE = 36

/**
 * How far the reported status column runs below the Wi-Fi ring's page dots (iOS 27.1 simulator).
 * iOS reports no frame for what the column draws, so these are calibrated, not measured.
 */
export const DUO_STATUS_COLUMN_SLACK_FOLDED = 23
export const DUO_STATUS_COLUMN_SLACK_UNFOLDED = 26
/**
 * Kept below the dots on top of the column gap: a Focus or Location icon above the clock pushes
 * the dots ~10pt into the slack, leaving clear space above the first rail control.
 */
export const DUO_STATUS_FOCUS_ROW_MARGIN = 13

/**
 * The Duo cover's status glyph, measured on iOS 27.1: a 37pt mark 29.33pt from the screen edge.
 * The inner display reports only the status column, so its row uses this glyph's center.
 */
export const DUO_STATUS_GLYPH_FROM_EDGE = 29.33
export const DUO_STATUS_GLYPH_SIZE = 37
/** The Wi-Fi/battery ring that glyph draws: 41pt across, 3.5pt stroke, measured on the iOS 27.1 simulator. */
export const DUO_STATUS_RING_DIAMETER = 41

const STATUS_ROW_CENTER_FROM_EDGE = DUO_STATUS_GLYPH_FROM_EDGE + DUO_STATUS_GLYPH_SIZE / 2

export type DuoRailControlFrame = {
  top: number
  left: number
  size: number
}

export type DuoStatusRowArgs = {
  windowWidth: number
  windowHeight: number
  strip: SideRailStrip
  occlusions: readonly ReservedRect[]
}

function statusColumn(args: DuoStatusRowArgs): ReservedRect | null {
  const start = args.strip.side === 'right' ? args.windowWidth - args.strip.width : 0
  const end = start + args.strip.width
  return (
    args.occlusions.find(
      (region) =>
        region.x <= start + 1 &&
        region.x + region.width >= end - 1 &&
        (region.y <= 1 || region.y + region.height >= args.windowHeight - 1)
    ) ?? null
  )
}

function statusGlyph(
  column: ReservedRect,
  occlusions: readonly ReservedRect[]
): ReservedRect | null {
  const fromTop = column.y <= 1
  let mark: ReservedRect | null = null
  for (const region of occlusions) {
    const inside =
      region !== column &&
      region.width < column.width - 1 &&
      region.x + region.width > column.x &&
      region.x < column.x + column.width &&
      region.y + region.height > column.y &&
      region.y < column.y + column.height
    if (!inside) {
      continue
    }
    if (mark === null) {
      mark = region
      continue
    }
    const closerToEdge = fromTop
      ? region.y + region.height / 2 < mark.y + mark.height / 2
      : region.y + region.height / 2 > mark.y + mark.height / 2
    if (closerToEdge) {
      mark = region
    }
  }
  return mark
}

function glyphCenter(column: ReservedRect, occlusions: readonly ReservedRect[]): number | null {
  const mark = statusGlyph(column, occlusions)
  return mark === null ? null : mark.y + mark.height / 2
}

/** Vertical center of the battery, wifi and Control Center row, in window points. */
export function duoStatusRowCenter(args: DuoStatusRowArgs): number {
  const column = statusColumn(args)
  const measured = column === null ? null : glyphCenter(column, args.occlusions)
  if (measured !== null) {
    return measured
  }
  const fromTop = column !== null ? column.y <= 1 : args.strip.top > 1
  return fromTop ? STATUS_ROW_CENTER_FROM_EDGE : args.windowHeight - STATUS_ROW_CENTER_FROM_EDGE
}

/** Horizontal center of the status glyph (the Wi-Fi and battery ring), in window points. */
export function duoStatusGlyphMidX(args: DuoStatusRowArgs): number {
  return clusterMidX(args, statusColumn(args))
}

/**
 * Below the status glyph's dots, on the status cluster's midX, pulled into the reported column's
 * empty bottom slack so usage rings below have room. A bottom column clears upward.
 */
export function duoRailBackFrame(args: DuoStatusRowArgs): DuoRailControlFrame {
  const size = DUO_RAIL_BACK_SIZE
  const column = statusColumn(args)
  const span = columnSpan(args, column)
  const left = controlLeft(clusterMidX(args, column), span, size)
  const fromTop = column !== null ? column.y <= 1 : args.strip.top > 1
  const occludedEdge = statusOcclusionEdge(args, column, fromTop)
  const lift =
    column !== null
      ? (statusGlyph(column, args.occlusions) !== null
          ? DUO_STATUS_COLUMN_SLACK_FOLDED
          : DUO_STATUS_COLUMN_SLACK_UNFOLDED) -
        DUO_STATUS_FOCUS_ROW_MARGIN -
        spacing.xs
      : -spacing.xs
  const top = fromTop ? occludedEdge - lift : occludedEdge + lift - size
  return { top, left, size }
}

export type DuoRailJumpFrames = {
  previous: DuoRailControlFrame
  latest: DuoRailControlFrame
}

/**
 * ↑ above ↓, on the status cluster's midX, with a gap above the composer.
 * Null when that stack would meet the back button or the status occlusion.
 * While the keyboard is up the back button is hidden, so the stack may use that slot.
 */
export function duoRailJumpFrames(
  args: DuoStatusRowArgs & { composerTop: number; keyboardUp: boolean }
): DuoRailJumpFrames | null {
  if (!(args.composerTop > 0)) {
    return null
  }
  const back = duoRailBackFrame(args)
  const column = statusColumn(args)
  const span = columnSpan(args, column)
  const size = DUO_RAIL_CONTROL_SIZE
  const left = controlLeft(clusterMidX(args, column), span, size)
  const gap = spacing.sm
  const latestTop = args.composerTop - gap - size
  const previousTop = latestTop - gap - size
  if (previousTop < args.strip.top || latestTop + size > args.composerTop - gap) {
    return null
  }
  const fromTop = column !== null ? column.y <= 1 : args.strip.top > 1
  if (fromTop) {
    const floor = args.keyboardUp ? args.strip.top : back.top + back.size + gap
    if (previousTop < floor) {
      return null
    }
  } else {
    // A bottom column's free space is above Back. While the keyboard hides Back, stop at the column.
    const limit = args.keyboardUp ? statusOcclusionEdge(args, column, false) : back.top - gap
    if (latestTop + size > limit) {
      return null
    }
  }
  return {
    previous: { top: previousTop, left, size },
    latest: { top: latestTop, left, size }
  }
}

/** The span of the column a collapsed chat leaves empty: below Back, above any visible jump arrows. */
export function duoRailFreeBand(
  args: DuoStatusRowArgs & {
    composerTop: number
    backShown: boolean
    /** Jump arrows actually drawn in the rail. Hidden arrows leave their slot for rings. */
    visibleJumpButtons?: number
  }
): { top: number; bottom: number } | null {
  const back = duoRailBackFrame(args)
  const gap = spacing.sm
  const jumps = Math.max(0, Math.min(2, Math.trunc(args.visibleJumpButtons ?? 0)))
  const jumpBottom = args.composerTop - (jumps + 1) * gap - jumps * DUO_RAIL_CONTROL_SIZE
  const column = statusColumn(args)
  const bottomColumn = column !== null && column.y + column.height / 2 > args.windowHeight / 2
  if (bottomColumn && args.backShown) {
    const bottom = Math.min(jumpBottom, back.top - gap)
    return bottom > 0 ? { top: 0, bottom } : null
  }
  // With no rail Back the band starts at the window top, and the shell places it under the status glyph.
  // With rail Back it starts right below Back so the ring stack's own top padding supplies the gap.
  const top = args.backShown ? back.top + back.size : 0
  return jumpBottom > top ? { top, bottom: jumpBottom } : null
}

function clusterMidX(args: DuoStatusRowArgs, column: ReservedRect | null): number {
  const mark = column === null ? null : statusGlyph(column, args.occlusions)
  if (mark !== null) {
    return mark.x + mark.width / 2
  }
  const onRight =
    column !== null
      ? column.x + column.width / 2 > args.windowWidth / 2
      : args.strip.side === 'right'
  return onRight ? args.windowWidth - STATUS_ROW_CENTER_FROM_EDGE : STATUS_ROW_CENTER_FROM_EDGE
}

function controlLeft(midX: number, span: { start: number; width: number }, size: number): number {
  const min = span.start
  const max = span.start + span.width - size
  return Math.min(Math.max(midX - size / 2, min), max)
}

function columnSpan(
  args: DuoStatusRowArgs,
  column: ReservedRect | null
): { start: number; width: number } {
  if (column !== null) {
    return { start: column.x, width: column.width }
  }
  if (args.strip.side === 'right') {
    return { start: args.windowWidth - args.strip.width, width: args.strip.width }
  }
  return { start: 0, width: args.strip.width }
}

function statusOcclusionEdge(
  args: DuoStatusRowArgs,
  column: ReservedRect | null,
  fromTop: boolean
): number {
  if (column !== null) {
    return fromTop ? column.y + column.height : column.y
  }
  return fromTop ? args.strip.top : args.windowHeight - args.strip.bottom
}
