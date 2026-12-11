import { Platform, StyleSheet } from 'react-native'

// Orca Mobile foundations, copied from the Paper file "Orca Mobile" (Foundations page).
// Values are Paper's as drawn; the board each group comes from is named above it.

export { darkColors, lightColors, type UiColorName, type UiColors } from './color-tokens'

// Space: 4 pt grid. Inside a group 4–12, between groups 24–32. 10, 11 and 13 exist for control heights.
export const space = {
  0.5: 2,
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 20,
  6: 24,
  8: 32,
  10: 40,
  11: 44,
  12: 48,
  13: 52,
  16: 64
} as const

// Screen margin and row inset: 16, or 20 on phones 414 pt and wider.
const WIDE_PHONE_MIN_WIDTH = 414

export function screenMargin(windowWidth: number): number {
  return windowWidth >= WIDE_PHONE_MIN_WIDTH ? space[5] : space[4]
}

// Radius: inner radius = outer radius − padding, so nested corners share one centre.
export const radius = {
  sm: 6,
  md: 10,
  lg: 16,
  xl: 28,
  full: 9999
} as const

// Borders: hairline separators (StyleSheet.hairlineWidth), 1 pt input and floating rings, 2 pt brand focus.
export const borderWidth = {
  // react-native-web's hairlineWidth is 1 px; Paper's hairline is 0.5.
  hairline: Platform.OS === 'web' ? 0.5 : StyleSheet.hairlineWidth,
  input: 1,
  focus: 2
} as const

// Touch: 44 pt hit areas (HIG; Android's 48 dp comes from hitSlop), control heights from Apple's scale.
export const hitTarget = 44

export const controlHeight = {
  compact: 32,
  default: 44,
  prominent: 52
} as const
