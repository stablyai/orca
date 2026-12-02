export type PeekSide = 'top' | 'bottom' | 'left' | 'right'

/** The card's `w-96`. */
const CARD_WIDTH = 384
/** About the height of a full Shortcut story card. */
const TALL_CARD_HEIGHT = 340
export const CARD_OFFSET = 4
export const WINDOW_MARGIN = 8

/** A card asked for beside its link opens on whichever side has room for it, left first, and below
 *  the link when neither does: a card pushed past the window's edge would put its actions out of reach. */
export function sideWithRoom(
  side: PeekSide,
  link: {
    getBoundingClientRect: () => { left: number; right: number; top: number; bottom: number }
  } | null,
  windowWidth: number = window.innerWidth,
  windowHeight?: number
): PeekSide {
  if (!link) {
    return side
  }
  const box = link.getBoundingClientRect()
  if (side === 'top') {
    // A link near the top would squeeze a tall card into a sliver; open below it when that has more room.
    if (box.top >= TALL_CARD_HEIGHT) {
      return 'top'
    }
    return (windowHeight ?? window.innerHeight) - box.bottom > box.top ? 'bottom' : 'top'
  }
  if (side !== 'left') {
    return side
  }
  const needed = Math.min(CARD_WIDTH, windowWidth - 2 * WINDOW_MARGIN) + CARD_OFFSET + WINDOW_MARGIN
  if (box.left >= needed) {
    return 'left'
  }
  return windowWidth - box.right >= needed ? 'right' : 'bottom'
}
