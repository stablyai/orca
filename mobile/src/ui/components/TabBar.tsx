import { Platform, StyleSheet } from 'react-native'
import { Icon, ICON_STROKE, SELECTED_ICON_STROKE, type UiIcon } from '../icon'
import { Pressable, View } from '../primitives'
import { useUiColors } from '../theme/use-ui-colors'
import { Text } from './Text'

// Paper Components › TabBar (iOS UITabBar, M3 navigation bar). 3–5 tabs with one-word noun labels.
// A tab navigates and never acts; switching draws at once, with no motion.

export type TabBarItem<Id extends string> = {
  id: Id
  label: string
  icon: UiIcon
  // A 6 pt danger dot over the icon (no count).
  badge?: boolean
  // Defaults to the label; pass one that names the badge when it shows.
  accessibilityLabel?: string
  testID?: string
}

export type TabBarProps<Id extends string> = {
  tabs: readonly TabBarItem<Id>[]
  selected: Id
  onSelect: (id: Id) => void
  // The safe-area bottom inset (useSafeAreaInsets().bottom); the tab row sits right on it.
  bottomInset: number
}

export function TabBar<Id extends string>({
  tabs,
  selected,
  onSelect,
  bottomInset
}: TabBarProps<Id>) {
  return (
    <View
      className="bg-background"
      style={{ paddingBottom: bottomInset }}
      // Android has no 'tabbar' role and crashes on mount; iOS keeps its tab-bar trait.
      accessibilityRole={Platform.OS === 'ios' ? 'tabbar' : 'tablist'}
    >
      <View className="bg-separator" style={{ height: StyleSheet.hairlineWidth }} />
      <View className="flex-row">
        {tabs.map((tab) => (
          <Tab
            key={tab.id}
            tab={tab}
            selected={tab.id === selected}
            onPress={() => onSelect(tab.id)}
          />
        ))}
      </View>
    </View>
  )
}

function Tab<Id extends string>({
  tab,
  selected,
  onPress
}: {
  tab: TabBarItem<Id>
  selected: boolean
  onPress: () => void
}) {
  const colors = useUiColors()
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={tab.accessibilityLabel ?? tab.label}
      accessibilityState={{ selected }}
      aria-selected={selected}
      onPress={onPress}
      testID={tab.testID}
      // The row's 8 top inset sits inside each tab, so the whole column is the hit area.
      className="flex-1 basis-0 items-center gap-0.5 pt-2"
    >
      <View className="size-6">
        <Icon
          icon={tab.icon}
          size={24}
          color={selected ? colors.brand : colors.mutedForeground}
          strokeWidth={selected ? SELECTED_ICON_STROKE : ICON_STROKE}
        />
        {tab.badge ? (
          // The 6 pt dot inside a 2 pt background ring, at top 0 / right −2 of the icon.
          <View
            pointerEvents="none"
            className="absolute -top-0.5 -right-1 size-2.5 rounded-full border-2 border-background bg-danger"
          />
        ) : null}
      </View>
      <Text
        variant="caption"
        weight={selected ? 'medium' : 'regular'}
        tone={selected ? 'brand' : 'muted'}
        numberOfLines={1}
      >
        {tab.label}
      </Text>
    </Pressable>
  )
}
