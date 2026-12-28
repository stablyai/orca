import { Easing } from 'react-native-reanimated'
import { SHEET_CURVE, SHEET_DISMISS_MS, SHEET_PRESENT_MS } from '../motion/sheet-motion-values'

export const BOTTOM_DRAWER_EASING = Easing.bezier(...SHEET_CURVE)
export const BOTTOM_DRAWER_SHOW_DURATION_MS = SHEET_PRESENT_MS
export const BOTTOM_DRAWER_HIDE_DURATION_MS = SHEET_DISMISS_MS
// Content within this many pixels of its top counts as at the top, so a pull-down takes the sheet.
export const TOP_SCROLL_EPSILON = 1
