import type { MobileNativeChatAskSheetHeight } from '../../session/native-chat/input/prompts/MobileNativeChatAsk'

const HEIGHTS: readonly MobileNativeChatAskSheetHeight[] = ['low', 'mid', 'high']

/** Under this a press on the handle is a tap, not a drag. */
const TAP_SLOP = 8
/** A drag let go this close to the screen's bottom edge folds the sheet from any height. */
const FOLD_EDGE = 64

/** A portrait screen opens the answer sheet at the card's usual height; a landscape one, low. */
export function botItemAskSheetOpenHeight(window: {
  width: number
  height: number
}): MobileNativeChatAskSheetHeight {
  return window.width > window.height ? 'low' : 'mid'
}

/** One height up or down; down from low folds the sheet, as Not now does. */
export function botItemAskSheetStep(
  height: MobileNativeChatAskSheetHeight,
  way: 'up' | 'down'
): MobileNativeChatAskSheetHeight | 'fold' {
  const at = HEIGHTS.indexOf(height) + (way === 'up' ? 1 : -1)
  return at < 0 ? 'fold' : HEIGHTS[Math.min(at, HEIGHTS.length - 1)]!
}

/** Where a press on the handle leaves the sheet: a tap goes one height up (the top wraps to low), a drag
 *  one height its way, and a drag let go at the screen's bottom edge folds it from any height. */
export function botItemAskSheetAfterGesture(
  height: MobileNativeChatAskSheetHeight,
  gesture: { dy: number; endY: number; windowHeight: number }
): MobileNativeChatAskSheetHeight | 'fold' {
  if (Math.abs(gesture.dy) < TAP_SLOP) {
    return HEIGHTS[(HEIGHTS.indexOf(height) + 1) % HEIGHTS.length]!
  }
  if (gesture.dy > 0 && gesture.endY >= gesture.windowHeight - FOLD_EDGE) {
    return 'fold'
  }
  return botItemAskSheetStep(height, gesture.dy < 0 ? 'up' : 'down')
}

/** Whether a comment card measured in the window shows all its words inside a view measured there: its
 *  edges, down to where the words start and from where they end, may be cut; a point of rounding counts. */
export function botItemAskCommentWhole(
  card: { top: number; height: number },
  view: { top: number; height: number },
  words: { top: number; bottom: number }
): boolean {
  return (
    card.top + words.top >= view.top - 1 &&
    card.top + card.height - words.bottom <= view.top + view.height + 1
  )
}
