import type { DuoRailControlFrame } from '../../layout/duo-status-row'
import type { SideRailStrip } from '../../layout/side-rail-strip'
import type { BackSwitcherItem, BackSwitcherSection } from './back-switcher-sections'

export const BACK_SWITCHER_LONG_PRESS_MS = 300
export const BACK_SWITCHER_ROW_HEIGHT = 42
export const BACK_SWITCHER_SECTION_HEADER_HEIGHT = 26
export const BACK_SWITCHER_LIST_VERTICAL_PADDING = 6
export const BACK_SWITCHER_EDGE_ZONE_HEIGHT = 40
export const BACK_SWITCHER_MIN_SCROLL_SPEED = 140
export const BACK_SWITCHER_MAX_SCROLL_SPEED = 420

const POPOVER_PREFERRED_WIDTH = 264
const POPOVER_MIN_WIDTH = 200
const POPOVER_MAX_HEIGHT_RATIO = 0.56
const POPOVER_RAIL_GAP = 10
const POPOVER_EDGE_MARGIN = 12
const EMPTY_POPOVER_HEIGHT = 84

export type BackSwitcherLayoutEntry =
  | { kind: 'header'; sectionId: 'bots' | 'threads'; title: string; top: number; height: number }
  | { kind: 'item'; item: BackSwitcherItem; top: number; height: number }

export type BackSwitcherLayout = {
  entries: readonly BackSwitcherLayoutEntry[]
  contentHeight: number
}

export type PopoverFrame = {
  left: number
  top: number
  width: number
  height: number
  maxHeight: number
}

export function buildBackSwitcherLayout(
  sections: readonly BackSwitcherSection[]
): BackSwitcherLayout {
  const entries: BackSwitcherLayoutEntry[] = []
  let y = BACK_SWITCHER_LIST_VERTICAL_PADDING
  for (const section of sections) {
    if (section.items.length === 0) {
      continue
    }
    entries.push({
      kind: 'header',
      sectionId: section.id,
      title: section.title,
      top: y,
      height: BACK_SWITCHER_SECTION_HEADER_HEIGHT
    })
    y += BACK_SWITCHER_SECTION_HEADER_HEIGHT
    for (const item of section.items) {
      entries.push({
        kind: 'item',
        item,
        top: y,
        height: BACK_SWITCHER_ROW_HEIGHT
      })
      y += BACK_SWITCHER_ROW_HEIGHT
    }
  }
  const contentHeight =
    entries.length > 0 ? y + BACK_SWITCHER_LIST_VERTICAL_PADDING : EMPTY_POPOVER_HEIGHT
  return { entries, contentHeight }
}

export function computePopoverFrame(args: {
  backFrame: DuoRailControlFrame
  strip: SideRailStrip
  windowWidth: number
  windowHeight: number
  insets: { top: number; right: number; bottom: number; left: number }
  contentHeight: number
}): PopoverFrame {
  const { backFrame, strip, windowWidth, windowHeight, insets, contentHeight } = args
  const topBound = Math.max(insets.top, POPOVER_EDGE_MARGIN)
  const bottomBound = Math.max(
    topBound + 120,
    windowHeight - Math.max(insets.bottom, POPOVER_EDGE_MARGIN)
  )
  const availableHeight = bottomBound - topBound
  const maxHeight = Math.min(availableHeight, Math.round(windowHeight * POPOVER_MAX_HEIGHT_RATIO))
  const height = Math.max(EMPTY_POPOVER_HEIGHT, Math.min(contentHeight, maxHeight))

  const availableWidth =
    strip.side === 'right'
      ? backFrame.left - POPOVER_RAIL_GAP - Math.max(insets.left, POPOVER_EDGE_MARGIN)
      : windowWidth -
        (backFrame.left + backFrame.size + POPOVER_RAIL_GAP) -
        Math.max(insets.right, POPOVER_EDGE_MARGIN)

  const width = Math.max(
    Math.min(POPOVER_MIN_WIDTH, windowWidth - POPOVER_EDGE_MARGIN * 2),
    Math.min(POPOVER_PREFERRED_WIDTH, availableWidth)
  )

  const rawLeft =
    strip.side === 'right'
      ? backFrame.left - POPOVER_RAIL_GAP - width
      : backFrame.left + backFrame.size + POPOVER_RAIL_GAP
  const minLeft = Math.max(insets.left, POPOVER_EDGE_MARGIN)
  const maxLeft = Math.max(
    minLeft,
    windowWidth - Math.max(insets.right, POPOVER_EDGE_MARGIN) - width
  )
  const left = Math.min(maxLeft, Math.max(minLeft, rawLeft))

  const rawTop = backFrame.top
  const maxTop = Math.max(topBound, bottomBound - height)
  const top = Math.min(maxTop, Math.max(topBound, rawTop))

  return { left, top, width, height, maxHeight }
}

export function hitTestBackSwitcherRow(args: {
  pointerX: number
  pointerY: number
  popoverFrame: PopoverFrame
  scrollOffset: number
  entries: readonly BackSwitcherLayoutEntry[]
}): BackSwitcherItem | null {
  const { pointerX, pointerY, popoverFrame, scrollOffset, entries } = args
  if (
    pointerX < popoverFrame.left ||
    pointerX > popoverFrame.left + popoverFrame.width ||
    pointerY < popoverFrame.top ||
    pointerY > popoverFrame.top + popoverFrame.height
  ) {
    return null
  }
  const contentY = pointerY - popoverFrame.top + scrollOffset
  for (const entry of entries) {
    if (entry.kind !== 'item') {
      continue
    }
    if (contentY >= entry.top && contentY < entry.top + entry.height) {
      return entry.item
    }
  }
  return null
}

/**
 * Computes auto-scroll velocity in points/second when the finger drags inside the top or bottom
 * edge zone of an overflowing popover. Returns 0 outside the edge zones or when already at the end.
 */
export function computeEdgeAutoScrollVelocity(args: {
  pointerX: number
  pointerY: number
  popoverFrame: PopoverFrame
  scrollOffset: number
  maxScrollOffset: number
}): number {
  const { pointerX, pointerY, popoverFrame, scrollOffset, maxScrollOffset } = args
  if (maxScrollOffset <= 0) {
    return 0
  }
  if (pointerX < popoverFrame.left || pointerX > popoverFrame.left + popoverFrame.width) {
    return 0
  }
  const localY = pointerY - popoverFrame.top
  if (localY < 0 || localY > popoverFrame.height) {
    return 0
  }
  const edgeZone = Math.min(BACK_SWITCHER_EDGE_ZONE_HEIGHT, popoverFrame.height / 3)
  if (localY < edgeZone && scrollOffset > 0) {
    const intensity = Math.min(1, Math.max(0, (edgeZone - localY) / edgeZone))
    return -(
      BACK_SWITCHER_MIN_SCROLL_SPEED +
      (BACK_SWITCHER_MAX_SCROLL_SPEED - BACK_SWITCHER_MIN_SCROLL_SPEED) * intensity
    )
  }
  const distFromBottom = popoverFrame.height - localY
  if (distFromBottom < edgeZone && scrollOffset < maxScrollOffset) {
    const intensity = Math.min(1, Math.max(0, (edgeZone - distFromBottom) / edgeZone))
    return (
      BACK_SWITCHER_MIN_SCROLL_SPEED +
      (BACK_SWITCHER_MAX_SCROLL_SPEED - BACK_SWITCHER_MIN_SCROLL_SPEED) * intensity
    )
  }
  return 0
}
