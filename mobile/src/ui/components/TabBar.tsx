import type { IconSvgObject } from '@hugeicons/core-free-icons/types'
import { Pressable, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Icon } from '../icons/Icon'
import { borderWidth, radius, space } from '../theme/tokens'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'
import { Badge } from './Badge'
import { Text } from './Text'

const ICON_SIZE = 24
// Paper's dot sits 2 past the icon's right edge, flush with its top, inside a 2 pt background ring.
const DOT_RING = 10
const DOT_RIGHT = -2
const DOT_SIZE = 6

const sheet = uiStyleSheet(({ colors }) => ({
  bar: {
    flexDirection: 'row',
    borderTopWidth: borderWidth.hairline,
    borderTopColor: colors.separator
  },
  tab: { flex: 1, alignItems: 'center', gap: space[0.5], paddingTop: space[2] },
  iconBox: { width: ICON_SIZE, height: ICON_SIZE },
  // Badge's dot comes in a 20 pt slot; centring it in a 10 pt circle draws the ring around the dot.
  dotRing: {
    position: 'absolute',
    top: -(DOT_RING - DOT_SIZE) / 2,
    right: DOT_RIGHT - (DOT_RING - DOT_SIZE) / 2,
    width: DOT_RING,
    height: DOT_RING,
    borderRadius: radius.full,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))

export type TabBarTab<K extends string> = {
  key: K
  // One-word noun.
  label: string
  icon: IconSvgObject
  // Shows the dot; screen readers hear it after the tab's label, e.g. "Needs you".
  badge?: string
}

export type TabBarProps<K extends string> = {
  // 3–5 tabs. The bar navigates and never acts, and it never hides on push.
  tabs: readonly TabBarTab<K>[]
  selected: K
  onSelect: (key: K) => void
}

/** The app's bottom tabs, above the home indicator. Switching tabs has no motion and no haptic. */
export function TabBar<K extends string>({
  tabs,
  selected,
  onSelect
}: TabBarProps<K>): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const insets = useSafeAreaInsets()
  // Without a home indicator, keep the 8 above the icons below the labels too.
  const paddingBottom = Math.max(insets.bottom, space[2])
  return (
    <View role="tablist" style={styles.bar}>
      {tabs.map((tab) => {
        const isSelected = tab.key === selected
        return (
          <Pressable
            key={tab.key}
            role="tab"
            aria-selected={isSelected}
            aria-label={tab.badge ? `${tab.label}, ${tab.badge}` : undefined}
            onPress={() => onSelect(tab.key)}
            style={[styles.tab, { paddingBottom }]}
          >
            <View style={styles.iconBox}>
              <Icon icon={tab.icon} size={ICON_SIZE} tone="secondary" selected={isSelected} />
              {tab.badge ? (
                <View style={styles.dotRing}>
                  <Badge />
                </View>
              ) : null}
            </View>
            <Text
              variant="caption"
              weight={isSelected ? 'medium' : undefined}
              tone={isSelected ? 'brandText' : 'mutedForeground'}
              numberOfLines={1}
            >
              {tab.label}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}
