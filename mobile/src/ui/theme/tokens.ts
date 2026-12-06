// Orca Mobile design tokens, copied from the Paper file "Orca Mobile" (Foundations).
// The one source for both the Tailwind theme (scripts/ui-theme-css.mjs) and JS-only colour props.
// Erasable TypeScript only: Node imports this file directly when it generates the CSS.

export const lightColors = {
  background: '#FFFFFF',
  backgroundGrouped: '#F0F0F3',
  card: '#FFFFFF',
  popover: '#FFFFFF',
  foreground: '#1C2024',
  mutedForeground: '#60646C',
  faintForeground: '#8B8D98',
  fill: '#0000330F',
  fillHover: '#00002D17',
  fillPressed: '#0009321F',
  separator: '#D9D9E0',
  input: '#CDCED6',
  borderStrong: '#B9BBC6',
  primary: '#1C2024',
  primaryForeground: '#FCFCFD',
  brand: '#5B5BD6',
  brandPressed: '#5151CD',
  brandSubtle: '#F0F1FE',
  brandSubtlePressed: '#DADCFF',
  brandBorder: '#B8BAF8',
  brandRing: '#9B9EF0',
  brandText: '#5753C6',
  brandForeground: '#FFFFFF',
  overlay: 'rgba(0, 0, 0, 0.6)',
  success: '#30A46C',
  successSubtle: '#E6F6EB',
  successText: '#218358',
  warning: '#FFC53D',
  warningSubtle: '#FFF7C2',
  warningText: '#AB6400',
  warningForeground: '#4F3422',
  danger: '#E5484D',
  dangerSubtle: '#FEEBEC',
  dangerText: '#CE2C31',
  info: '#0090FF',
  infoSubtle: '#E6F4FE',
  infoText: '#0D74CE'
} as const

export type UiColorName = keyof typeof lightColors
export type UiColors = Readonly<Record<UiColorName, string>>

export const darkColors: UiColors = {
  background: '#111113',
  backgroundGrouped: '#111113',
  card: '#18191B',
  popover: '#212225',
  foreground: '#EDEEF0',
  mutedForeground: '#B0B4BA',
  faintForeground: '#696E77',
  fill: '#DDEAF814',
  fillHover: '#D3EDF81D',
  fillPressed: '#D9EDFE25',
  separator: '#363A3F',
  input: '#43484E',
  borderStrong: '#5A6169',
  primary: '#EDEEF0',
  primaryForeground: '#111113',
  brand: '#5B5BD6',
  brandPressed: '#6E6ADE',
  brandSubtle: '#202248',
  brandSubtlePressed: '#303374',
  brandBorder: '#4A4A95',
  brandRing: '#5958B1',
  brandText: '#B1A9FF',
  brandForeground: '#FFFFFF',
  overlay: 'rgba(0, 0, 0, 0.9)',
  success: '#30A46C',
  successSubtle: '#132D21',
  successText: '#3DD68C',
  warning: '#FFC53D',
  warningSubtle: '#302008',
  warningText: '#FFCA16',
  warningForeground: '#4F3422',
  danger: '#E5484D',
  dangerSubtle: '#3B1219',
  dangerText: '#FF9592',
  info: '#0090FF',
  infoSubtle: '#0D2847',
  infoText: '#70B8FF'
}

// HIG Dynamic Type default (Large) sizes. Headline is body at semibold, so it has no token.
export const textStyles = {
  caption: { fontSize: 12, lineHeight: 16 },
  footnote: { fontSize: 13, lineHeight: 18 },
  subhead: { fontSize: 15, lineHeight: 20 },
  body: { fontSize: 17, lineHeight: 22 },
  title: { fontSize: 20, lineHeight: 25 },
  display: { fontSize: 28, lineHeight: 34 }
} as const

export type UiTextStyle = keyof typeof textStyles

// SF Pro's Medium and Semibold sit at 510 and 590. React Native only takes hundreds, and iOS maps
// '500' and '600' to those same faces; the web page can ask for the exact axis values.
export const fontWeights = {
  regular: { native: '400', web: '400' },
  medium: { native: '500', web: '510' },
  semibold: { native: '600', web: '590' },
  bold: { native: '700', web: '700' }
} as const

export const SPACING_UNIT = 4

export const radii = {
  sm: 6,
  md: 10,
  lg: 16,
  xl: 28
} as const

// Elevation 1 (menus, toasts, popovers) and 2 (custom sheets, dialogs): Geist layered shadows plus a
// 1 pt separator ring. Dark mode keeps only the ring; raised surfaces get lighter instead.
const MENU_SHADOW = '0 1px 1px #00000005, 0 4px 8px -4px #0000000A, 0 16px 24px -8px #0000000F'
const MODAL_SHADOW = '0 1px 1px #00000005, 0 8px 16px -4px #0000000A, 0 24px 32px -8px #0000000F'
// A bottom sheet casts its modal shadow upwards.
const SHEET_SHADOW = '0 -1px 1px #00000005, 0 -8px 16px -4px #0000000A, 0 -24px 32px -8px #0000000F'

export function elevationShadows(colors: UiColors, dark: boolean) {
  const ring = `0 0 0 1px ${colors.separator}`
  return {
    menu: dark ? ring : `${ring}, ${MENU_SHADOW}`,
    modal: dark ? ring : `${ring}, ${MODAL_SHADOW}`,
    sheet: dark ? ring : `${ring}, ${SHEET_SHADOW}`
  }
}

export const controlHeights = {
  compact: 32,
  default: 44,
  prominent: 52
} as const

export const HIT_TARGET = 44

export const iconSizes = {
  meta: 16,
  inline: 20,
  bar: 24,
  empty: 32
} as const
