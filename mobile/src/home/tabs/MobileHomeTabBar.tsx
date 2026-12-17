import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type HostInstance
} from 'react-native'
import { createContext, use, useEffect, useState, type ReactNode, type Ref } from 'react'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { AgentSpinnerActiveContext } from '../../agents/presentation/agent-spinner-visibility'
import { pressFeedbackStyle } from '../../components/controls/press-feedback'
import { NavBarBadge } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useSoftKeyboard } from '../../platform/keyboard/keyboard-occlusion'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { HOME_TAB_ICONS, type HomeTabIconProps } from './home-tab-icons'
import { HOME_EASE_OUT, type HomeBarTabId, type HomeTabId } from './home-tabs'

export const HOME_TAB_BAR_HEIGHT = 52

// Below this share of the width a tab's label steps down a point, so six labels fit a 375 pt phone.
const COMPACT_TAB_WIDTH = 66
// Lets the trailing More tab step its label down with the rest.
const CompactTabsContext = createContext(false)

export function MobileHomeTabBar(props: {
  tabs: readonly HomeBarTabId[]
  active: HomeTabId
  bottomInset: number
  /** Agents that need you; shown on Agents. */
  agentsBadge: number
  /** Bots' Needs you items; shown on Bots. */
  botsBadge: number
  onSelect: (tab: HomeTabId) => void
  /** Rendered after the tabs, in the bar's last slot. */
  trailing?: ReactNode
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { width } = useWindowDimensions()
  // The More menu takes the bar's last slot.
  const slots = props.tabs.length + (props.trailing ? 1 : 0)
  const compact = (width - 2 * spacing.xs) / slots < COMPACT_TAB_WIDTH
  const labels: Record<HomeBarTabId, string> = {
    feed: t('home.tabs.feed', 'Feed'),
    bots: t('home.tabs.bots', 'Bots'),
    agents: t('home.tabs.agents', 'Agents'),
    fleet: t('home.tabs.fleet', 'Fleet'),
    usage: t('home.tabs.usage', 'Usage')
  }
  const badges: Partial<Record<HomeBarTabId, number>> = {
    agents: props.agentsBadge,
    bots: props.botsBadge
  }
  return (
    <View
      // Why lg: some Android tablets report a gesture inset smaller than the visible pill (#41969).
      style={[styles.bar, { paddingBottom: Math.max(props.bottomInset, spacing.lg) }]}
      // Android has no 'tabbar' role and crashes on mount; iOS keeps its tab-bar trait.
      accessibilityRole={Platform.OS === 'ios' ? 'tabbar' : 'tablist'}
    >
      <CompactTabsContext value={compact}>
        {props.tabs.map((tab) => (
          <TabButton
            key={tab}
            icon={HOME_TAB_ICONS[tab]}
            label={labels[tab]}
            selected={tab === props.active}
            badge={badges[tab] ?? 0}
            onPress={() => props.onSelect(tab)}
          />
        ))}
        {props.trailing}
      </CompactTabsContext>
    </View>
  )
}

export function TabButton(props: {
  icon: (props: HomeTabIconProps) => React.JSX.Element
  label: string
  selected: boolean
  badge: number
  onPress: () => void
  /** Set when the tab opens a menu rather than a page. */
  expanded?: boolean
  ref?: Ref<HostInstance>
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const Icon = props.icon
  const tint = props.selected ? colors.textPrimary : colors.textMuted
  const compact = use(CompactTabsContext)
  return (
    <Pressable
      ref={props.ref}
      accessibilityRole="tab"
      accessibilityLabel={props.badge > 0 ? `${props.label}, ${props.badge}` : props.label}
      accessibilityState={{
        selected: props.selected,
        ...(props.expanded !== undefined && { expanded: props.expanded })
      }}
      onPress={props.onPress}
      // A tab is a button, so it dims while held; it never scales.
      style={({ pressed }) => [
        styles.tab,
        pressFeedbackStyle('button', pressed, { fill: colors.translucentFill, reduceMotion: false })
      ]}
    >
      <View style={styles.icon}>
        <Icon size={24} color={tint} active={props.selected} />
        <TabBadge count={props.badge} />
      </View>
      <Text
        style={[styles.label, compact && styles.labelCompact, { color: tint }]}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.85}
      >
        {props.label}
      </Text>
    </Pressable>
  )
}

export function HomeTabPane(props: {
  visible: boolean
  spinnerActive: boolean
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={props.visible ? styles.fill : styles.hidden}>
      <AgentSpinnerActiveContext value={props.spinnerActive}>
        {props.children}
      </AgentSpinnerActiveContext>
    </View>
  )
}

// The keyboard covers the tab bar, so it steps out and a tab's bottom search bar sits right on the keyboard.
export function HomeTabBarUnderKeyboard(props: { focused: boolean; children: ReactNode }) {
  const styles = useThemedStyles(stylesSheet)
  const keyboardUp = useSoftKeyboard().visible
  // Hidden, not unmounted, so its badges don't replay their entrance; a keyboard above Home leaves it be.
  return <View style={props.focused && keyboardUp && styles.hidden}>{props.children}</View>
}

const BADGE_IN_MS = 150
const BADGE_OUT_MS = 120
const BADGE_FROM_SCALE = 0.9

/**
 * Needs-you count on a tab: it fades in growing from 0.9, fades out when the count reaches 0, and
 * stays still while the count changes. Shared values, not layout animations: the tab bar hides with
 * display none under the keyboard, which a layout animation would read as an unmount and a remount.
 */
function TabBadge({ count }: { count: number }) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  // Reduce Motion keeps the fade and drops the growth.
  const reduceMotion = useReduceMotion()
  const shown = count > 0
  // The count it fades out with once it reaches 0.
  const [lastCount, setLastCount] = useState(count)
  if (shown && count !== lastCount) {
    setLastCount(count)
  }
  const progress = useSharedValue(0)
  useEffect(() => {
    progress.set(
      withTiming(shown ? 1 : 0, {
        duration: shown ? BADGE_IN_MS : BADGE_OUT_MS,
        easing: HOME_EASE_OUT,
        reduceMotion: ReduceMotion.Never
      })
    )
  }, [progress, shown])
  const style = useAnimatedStyle(() => ({
    opacity: progress.get(),
    transform: [
      { scale: reduceMotion ? 1 : BADGE_FROM_SCALE + (1 - BADGE_FROM_SCALE) * progress.get() }
    ]
  }))
  return (
    <Animated.View style={[styles.badgeAnchor, style]} pointerEvents="none">
      <NavBarBadge
        count={shown ? count : lastCount}
        color={colors.agentQuestion}
        ringColor={colors.bgBase}
        style={styles.badge}
      />
    </Animated.View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  bar: {
    flexDirection: 'row',
    paddingTop: 6,
    paddingHorizontal: spacing.xs,
    backgroundColor: colors.bgBase,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle
  },
  tab: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    gap: 3,
    paddingTop: 2
  },
  icon: { width: 30, height: 26, alignItems: 'center', justifyContent: 'center' },
  label: type.tabLabel,
  labelCompact: { fontSize: 10, letterSpacing: -0.1 },
  // Over the glyph's top-right shoulder, with room past the 30 pt icon box so "99+" never wraps.
  badgeAnchor: {
    position: 'absolute',
    top: -spacing.xs,
    left: 20,
    right: -36,
    alignItems: 'flex-start'
  },
  badge: { position: 'relative', top: 0, right: 0 },
  fill: { flex: 1 },
  hidden: { display: 'none' }
}))
