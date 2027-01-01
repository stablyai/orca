import type { EdgeInsets } from 'react-native-safe-area-context'

const MENU_WIDTH = 250
export const WIDE_MENU_WIDTH = 320
const ANCHOR_GAP = 6
const EDGE_INSET = 8
/** An icon button this small is covered by its menu, which grows out of it; a title or a row is not. */
const COVERED_ANCHOR = 60

type AnchorBox = { x: number; y: number; width: number; height: number }

/** Over a round button from its top edge (its bottom edge in the lower half); below or above anything wider. */
export type PullDownMenuPlacement = {
  left: number
  width: number
  maxHeight: number
  /** The button it stands over, which has to go while it does. */
  covers: AnchorBox | null
} & ({ top: number } | { bottom: number })

/** Right-aligned to the button (or left-aligned, or centred under a title), then kept inside the window's safe area. */
export function placePullDownMenu(args: {
  anchor: AnchorBox
  window: { width: number; height: number }
  insets: EdgeInsets
  align?: 'start' | 'end' | 'center'
  /** Height an open keyboard covers at the window's bottom. */
  keyboard?: number
  menuWidth?: number
  /** Labels keep their room at a larger system text size. */
  textScale?: number
}): PullDownMenuPlacement {
  const {
    anchor,
    window,
    insets,
    align = 'end',
    keyboard = 0,
    menuWidth = MENU_WIDTH,
    textScale = 1
  } = args
  const minLeft = insets.left + EDGE_INSET
  const maxRight = window.width - insets.right - EDGE_INSET
  const width = Math.max(0, Math.min(menuWidth * Math.max(1, textScale), maxRight - minLeft))
  const preferredLeft =
    align === 'center'
      ? anchor.x + (anchor.width - width) / 2
      : align === 'start'
        ? anchor.x
        : anchor.x + anchor.width - width
  const left = Math.max(minLeft, Math.min(preferredLeft, maxRight - width))
  const covers = anchor.width <= COVERED_ANCHOR && keyboard === 0 ? anchor : null
  // Long menus scroll instead of running off a short (landscape) screen.
  if (anchor.y + anchor.height / 2 > (window.height - keyboard) / 2) {
    const bottom = covers
      ? window.height - anchor.y - anchor.height
      : window.height - anchor.y + ANCHOR_GAP
    return {
      left,
      width,
      covers,
      bottom,
      maxHeight: Math.max(0, window.height - bottom - insets.top - EDGE_INSET)
    }
  }
  const top = covers ? anchor.y : anchor.y + anchor.height + ANCHOR_GAP
  return {
    left,
    width,
    covers,
    top,
    maxHeight: Math.max(0, window.height - top - Math.max(insets.bottom, keyboard) - EDGE_INSET)
  }
}
