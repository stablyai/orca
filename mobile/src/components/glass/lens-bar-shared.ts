import type { ReactNode } from 'react'
import { StyleSheet, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native'
import { themedStyleSheet } from '../../theme/themed-styles'

/** Which copy of the items is drawn: on the bar, or enlarged inside the lens. */
export type LensLook = {
  inLens: boolean
  lifted: boolean
  /** Draw this much larger: iOS turns text ragged when a clipped view is scaled instead. */
  zoom?: number
}

export type LensBarProps = {
  /** The bar's own box: height, radius, padding and surface. */
  style: StyleProp<ViewStyle>
  barRef?: (node: unknown) => void
  onLayout?: (event: LayoutChangeEvent) => void
  accessibilityRole: 'tabbar' | 'tablist' | 'radiogroup'
  accessibilityLabel?: string
  /** The selected item, or -1 for none. */
  selected: number
  count: number
  /** Each item's width, where they differ; the page measures its own. */
  itemWidths?: readonly number[]
  /** A drag across the bar let go over this item. */
  onPick: (index: number) => void
  /** The lens comes to a finger anywhere on the bar, as a tab bar's does; else only the picked item lifts. */
  chases?: boolean
  /** How far the pill reaches past its item on each side. */
  bleed?: number
  /** Between the bar's edge and its items. */
  padding: number
  disabled?: boolean
  /** The bar's lifted colour in dark mode, opaque, to match its surface; light bars all lift to white. */
  litDark?: string
  /** What the bar floats over, seen where the lens overhangs it; the page by default. */
  ground?: string
  /** The items, each with a `tab` or `radio` role; drawn a second time for the lens. */
  children: (look: LensLook) => ReactNode
}

export const lensBarStylesSheet = themedStyleSheet((_colors, scheme) => ({
  row: { flex: 1, flexDirection: 'row' },
  // Darker than the bar in dark mode, as Apple draws it: a well, not a raised button.
  pill: {
    position: 'absolute',
    borderRadius: 999,
    backgroundColor: scheme === 'dark' ? 'rgba(0, 0, 0, 0.7)' : 'rgba(0, 0, 0, 0.075)'
  }
}))

const PAINTED: ReadonlySet<string> = new Set([
  'backgroundColor',
  'backdropFilter',
  'borderColor',
  'borderWidth',
  'borderRadius',
  'boxShadow'
])

/** What a bar's style paints, for the layer that swells, apart from what lays the bar out. */
export function splitBarStyle(style: StyleProp<ViewStyle>): {
  paint: ViewStyle
  layout: ViewStyle
} {
  const entries = Object.entries(StyleSheet.flatten(style) ?? {})
  return {
    paint: Object.fromEntries(entries.filter(([key]) => PAINTED.has(key))),
    layout: Object.fromEntries(entries.filter(([key]) => !PAINTED.has(key)))
  }
}
