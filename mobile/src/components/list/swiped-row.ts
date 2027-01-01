import { Platform } from 'react-native'
import { SETTLE_SPRING } from '../motion/sheet-motion-values'
import { FLICK_SPRING, RUBBER_BAND } from '../motion/gesture-release-motion'

// The width an action uncovers; a release heading past half of it settles open.
export const ACTION_WIDTH = 84
// A row is smaller than a sheet or the side panel, so it settles a little sooner; it never
// swings past where it rests, which would bare a sliver of the side with no action.
export const ROW_SETTLE = { ...SETTLE_SPRING, duration: 300, overshootClamping: true }
export const ROW_FLICK = { ...FLICK_SPRING, duration: 300 }
export const DRAG_CLICK_WINDOW_MS = 400
type SwipeRow = { shut: () => void }

// One open row at a time: touching a row shuts the one last swiped.
let lastSwipedRow: SwipeRow | null = null

export function takeLastSwiped(row: SwipeRow): void {
  if (lastSwipedRow !== row) {
    lastSwipedRow?.shut()
    lastSwipedRow = row
  }
}

/** Shuts the row left open, e.g. as its list starts scrolling. */
export function closeSwipedRow(): void {
  lastSwipedRow?.shut()
  lastSwipedRow = null
}

export function forgetLastSwiped(row: SwipeRow): void {
  if (lastSwipedRow === row) {
    lastSwipedRow = null
  }
}

const ON_PAGE = Platform.OS === 'web'

/**
 * An action, in sight only while the row is off it. The apps' screen readers pass over what is drawn clear; the
 * page's don't, so there it goes, if the row's menu has it too (`inMenu`): without one it is their only way to act.
 */
export function uncoveredStyle(uncovered: boolean, inMenu: boolean) {
  'worklet'
  return ON_PAGE && inMenu
    ? { display: uncovered ? ('flex' as const) : ('none' as const) }
    : { opacity: uncovered ? 1 : 0 }
}

// iOS's rubber band: the further past the actions, the less of the drag the row follows.
export function rubberBand(overshoot: number, rowWidth: number): number {
  'worklet'
  const band = RUBBER_BAND.edge
  return (overshoot * rowWidth * band) / (rowWidth + band * overshoot)
}

// A row that acts slides off, then its slot closes; one still there after that comes back.
export const COMMIT_EXIT_MS = 160
export const COMMIT_RESTORE_MS = 400
