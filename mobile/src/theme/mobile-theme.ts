import type { TextStyle } from 'react-native'
import { codeFontFamily } from './mobile-code-font'
import { darkPalette, lightPalette } from './mobile-palette'
import type { MobilePalette } from './mobile-palette-roles'

export type { MobilePalette } from './mobile-palette-roles'

// Each platform resolves its own mobile-palette file: iOS system colours, Material 3 on Android, desktop on the web.
// Read colours from here instead of introducing inline ones.

export type MobileColorScheme = 'light' | 'dark'

// Orca's accent, the seed of the Android palette; Compose hosts take it to theme their controls to match.
export const materialSeedColor = '#3276f2'

const palettes: Record<MobileColorScheme, MobilePalette> = {
  dark: darkPalette,
  light: lightPalette
}

export function paletteForScheme(scheme: MobileColorScheme): MobilePalette {
  return palettes[scheme]
}

let currentScheme: MobileColorScheme = 'dark'
const schemeListeners = new Set<() => void>()

export function getMobileColorScheme(): MobileColorScheme {
  return currentScheme
}

// For event handlers and effects; render code reads useMobileColors() so React Compiler sees the dependency.
export function getMobilePalette(): MobilePalette {
  return palettes[currentScheme]
}

export function applyMobileColorScheme(scheme: MobileColorScheme): void {
  if (scheme === currentScheme) {
    return
  }
  currentScheme = scheme
  for (const listener of schemeListeners) {
    listener()
  }
}

export function subscribeMobileColorScheme(listener: () => void): () => void {
  schemeListeners.add(listener)
  return () => {
    schemeListeners.delete(listener)
  }
}

export const spacing = {
  /** Between quiet lines that read as one list (item lines in a chat). */
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  xsm: 6,
  lg: 16,
  lgx: 20,
  xl: 24,
  xxl: 32
} as const

// Pages and grouped lists share one left edge: text in a group sits at groupInset + the row's padding.
export const layout = {
  screenInset: spacing.lg,
  groupInset: spacing.lg
} as const

// Three shape types: one radius for what you tap, one for what holds content, and concentric nesting.
export const radii = {
  /** Everything you tap: buttons, icon buttons, text fields, pickers, segmented controls, key caps. */
  control: 12,
  /** Labels and round buttons: badges, chips, status pills, dots, avatars, and the composer's own buttons. */
  pill: 999,
  /** Everything that holds content: cards, groups, sheets, banners, code boxes, multi-line boxes, menus. */
  surface: 16,
  /** Layers floating over content: the composer box and dialogs. */
  floating: 24,
  /** Square icon tiles. */
  tile: 10,
  /** Inline code, check squares and tiny icons. */
  mark: 4
} as const

/** A shape inside another keeps its curve parallel to the parent's: the parent radius minus the gap between them. */
export function concentricRadius(parentRadius: number, inset: number): number {
  return Math.max(radii.mark, parentRadius - inset)
}

// One size, leading and weight per text role; colour stays at the call site. rowTitle's weight comes from the row.
export const type = {
  pageTitle: { fontSize: 24, lineHeight: 30, fontWeight: '700', letterSpacing: -0.3 },
  detailTitle: { fontSize: 18, lineHeight: 24, fontWeight: '600', letterSpacing: -0.2 },
  navTitle: { fontSize: 16, lineHeight: 20, fontWeight: '600' },
  navSubtitle: { fontSize: 12, lineHeight: 16, fontWeight: '400' },
  /** Done takes fontWeight 600. */
  navAction: { fontSize: 16, lineHeight: 20, fontWeight: '400' },
  sectionHeader: { fontSize: 13, lineHeight: 18, fontWeight: '500' },
  rowTitle: { fontSize: 15, lineHeight: 20 },
  rowSubtitle: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
  rowValue: { fontSize: 15, lineHeight: 20, fontWeight: '400' },
  meta: { fontSize: 12, lineHeight: 16, fontWeight: '400', fontVariant: ['tabular-nums'] },
  body: { fontSize: 15, lineHeight: 22, fontWeight: '400' },
  chatBody: { fontSize: 16, lineHeight: 23, fontWeight: '400' },
  chatMeta: { fontSize: 12, lineHeight: 16, fontWeight: '400' },
  /** Chat Markdown headings; `##` is detailTitle. */
  chatHeading1: { fontSize: 20, lineHeight: 26, fontWeight: '600', letterSpacing: -0.2 },
  chatHeading3: { fontSize: 16, lineHeight: 22, fontWeight: '600' },
  /** Who spoke, on a turn's header line; the status beside it is chatMeta. */
  chatAuthor: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  footnote: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
  badge: { fontSize: 11, lineHeight: 13, fontWeight: '600', letterSpacing: 0.1 },
  tabLabel: { fontSize: 11, lineHeight: 13, fontWeight: '500' },
  button: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  buttonCompact: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  /** Placeholders take the same role. */
  field: { fontSize: 16, lineHeight: 22, fontWeight: '400' },
  code: { fontSize: 14, lineHeight: 20, fontFamily: codeFontFamily },
  codeDense: { fontSize: 12, lineHeight: 18, fontFamily: codeFontFamily },
  emptyTitle: { fontSize: 17, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2 },
  emptyBody: { fontSize: 15, lineHeight: 20, fontWeight: '400' }
} as const satisfies Record<string, TextStyle>

/** @deprecated use type.* */
export const typography = {
  titleSize: 18,
  bodySize: 14,
  metaSize: 12,
  monoFamily: codeFontFamily
} as const

// One press and one disabled look for every control; fills on press use colors.translucentFill.
export const feedback = {
  pressedOpacity: 0.7,
  disabledOpacity: 0.4
} as const

/** The pressed look for a button: `style={({ pressed }) => [styles.button, pressed && pressedStyle]}`. */
export const pressedStyle = { opacity: feedback.pressedOpacity } as const
