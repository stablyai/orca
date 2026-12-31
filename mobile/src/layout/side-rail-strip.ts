import { SIDE_RAIL_SLOTS, type SideRailSlot } from './side-rail-claims'

type Rect = {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** The part of a side inset strip below what occludes it, in window points. */
export type SideRailStrip = {
  side: 'left' | 'right'
  width: number
  top: number
  bottom: number
  height: number
}

export function hasTerminalDirectionPadSpace(strip: SideRailStrip | null): strip is SideRailStrip {
  return strip !== null && strip.height >= 224 && strip.width >= 60
}

/** Narrower than a key; the iPhone Duo's status column is 84. */
const MIN_STRIP_WIDTH = 60
/** Room for at least a few keys below the occluded part. */
const MIN_STRIP_HEIGHT = 160

/**
 * The side inset strip a rail of controls can use: a whole-height side inset that something as wide
 * as it occludes only in part, like the iPhone Duo's status column, less that part. Null for any
 * other window, so a landscape iPhone's rounded corners or camera island never get one.
 */
export function getSideRailStrip(args: {
  windowWidth: number
  windowHeight: number
  insets: { top: number; right: number; bottom: number; left: number }
  occlusions: readonly Rect[]
}): SideRailStrip | null {
  const { windowWidth, windowHeight, insets, occlusions } = args
  for (const side of ['right', 'left'] as const) {
    const width = insets[side]
    if (!(width >= MIN_STRIP_WIDTH)) {
      continue
    }
    const stripStart = side === 'right' ? windowWidth - width : 0
    const stripEnd = side === 'right' ? windowWidth : width
    const inStrip = occlusions.filter(
      (region) => region.x < stripEnd && region.x + region.width > stripStart
    )
    // The status column spans the strip's width from a screen edge; a camera island does neither.
    const statusColumn = inStrip.some(
      (region) =>
        region.x <= stripStart + 1 &&
        region.x + region.width >= stripEnd - 1 &&
        (region.y <= 1 || region.y + region.height >= windowHeight - 1)
    )
    if (!statusColumn) {
      continue
    }
    const occluded = inStrip
      .map((region) => ({ from: region.y, to: region.y + region.height }))
      .sort((a, b) => a.from - b.from)
    // The longest run of the strip nothing occludes, between the top and bottom insets.
    let best = { from: 0, to: 0 }
    let cursor = insets.top
    for (const span of [...occluded, { from: windowHeight - insets.bottom, to: windowHeight }]) {
      if (span.from - cursor > best.to - best.from) {
        best = { from: cursor, to: span.from }
      }
      cursor = Math.max(cursor, span.to)
    }
    if (best.to - best.from >= MIN_STRIP_HEIGHT) {
      return {
        side,
        width,
        top: best.from,
        bottom: windowHeight - best.to,
        height: best.to - best.from
      }
    }
  }
  return null
}

/** The strip less what the software keyboard covers of its bottom; null when it covers all of it. */
export function sideRailStripAboveKeyboard(
  strip: SideRailStrip | null,
  keyboardHeight: number
): SideRailStrip | null {
  if (strip === null || keyboardHeight <= strip.bottom) {
    return strip
  }
  const height = strip.height - (keyboardHeight - strip.bottom)
  return height > 0 ? { ...strip, bottom: keyboardHeight, height } : null
}

/** A round rail button, as the system draws its own on the iPhone Duo; 12 from the page, 24 from the edge. */
const SIDE_RAIL_BUTTON_SIZE = 48
const EDGE_SHARE = 2 / 3
/** The last button ends this far above the edge, over the home indicator's own space. */
const RAIL_BOTTOM_GAP = 24
/** On a closed iPhone Duo held sideways the rail is this short, so its buttons close up to keep them all. */
const RAIL_ROOMY_HEIGHT = 440
const DENSE_BUTTON_SIZE = 44
/** The least height for a list's tools and Home's tabs; under a keyboard only the ends of the rail show. */
const RAIL_FULL_HEIGHT = 380

/** Where the rail's buttons stand in the strip, and which of its slots have room. */
export function sideRailLayout(
  strip: SideRailStrip,
  keysClaimed = false
): {
  margins: { marginLeft: number; marginRight: number }
  bottom: number
  /** Buttons without gaps in their capsules, and closer groups. */
  buttonSize: number
  buttonGap: number
  groupGap: number
  slots: readonly SideRailSlot[]
} {
  const free = strip.width - SIDE_RAIL_BUTTON_SIZE
  const outside = Math.round(free * EDGE_SHARE)
  const inside = free - outside
  // A strip cut short by the keyboard ends at the keyboard, not in the home indicator's space.
  const bottom = strip.bottom > 2 * RAIL_BOTTOM_GAP ? strip.bottom + 8 : RAIL_BOTTOM_GAP
  const height = strip.height + strip.bottom - bottom
  return {
    margins:
      strip.side === 'right'
        ? { marginLeft: inside, marginRight: outside }
        : { marginLeft: outside, marginRight: inside },
    bottom,
    ...(height >= RAIL_ROOMY_HEIGHT || height < RAIL_FULL_HEIGHT
      ? { buttonSize: SIDE_RAIL_BUTTON_SIZE, buttonGap: 4, groupGap: 12 }
      : { buttonSize: DENSE_BUTTON_SIZE, buttonGap: 0, groupGap: 8 }),
    slots:
      height >= RAIL_FULL_HEIGHT
        ? SIDE_RAIL_SLOTS
        : // Over the keyboard the terminal's keys need the room more than the screen's own buttons.
          keysClaimed
          ? ['top', 'keys']
          : ['top', 'actions', 'main']
  }
}

/**
 * Whether screens stand their buttons in this strip: it has room for all of them, or only lacks it
 * while the keyboard is up, when they wait there out of sight rather than jump into the page.
 */
export function sideRailInUse(strip: SideRailStrip | null): boolean {
  return (
    strip !== null &&
    (strip.bottom > 2 * RAIL_BOTTOM_GAP || sideRailLayout(strip).slots === SIDE_RAIL_SLOTS)
  )
}
