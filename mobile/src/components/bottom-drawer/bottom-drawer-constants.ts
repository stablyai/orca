import { spacing } from '../../theme/mobile-theme'
import { Easing } from 'react-native-reanimated'
import { SHEET_CURVE, SHEET_DISMISS_MS, SHEET_PRESENT_MS } from '../motion/sheet-motion-values'

export const BOTTOM_DRAWER_EASING = Easing.bezier(...SHEET_CURVE)
export const BOTTOM_DRAWER_SHOW_DURATION_MS = SHEET_PRESENT_MS
export const BOTTOM_DRAWER_HIDE_DURATION_MS = SHEET_DISMISS_MS
// Content within this many pixels of its top counts as at the top, so a pull-down takes the sheet.
export const TOP_SCROLL_EPSILON = 1

/** Between a floating sheet and the screen's edges, on iOS 27's measure. */
export const SHEET_FLOAT_GAP = 8

/** Room below a sheet's content; a floating sheet's own gap already clears part of the home indicator. */
export const spaceUnderSheet = (bottomInset: number, floats: boolean): number =>
  floats ? Math.max(bottomInset - SHEET_FLOAT_GAP, spacing.lg) : bottomInset + spacing.lg
