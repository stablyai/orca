import { Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import { useEffect, type ReactNode } from 'react'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { AgentSpinnerActiveContext } from '../../agents/presentation/agent-spinner-visibility'
import { pressFeedbackStyle } from '../../components/controls/press-feedback'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useSoftKeyboard } from '../../platform/keyboard/keyboard-occlusion'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { HOME_TAB_ICONS, MoreIcon, type HomeTabIconProps } from './home-tab-icons'
import { HomeAttentionDot } from './HomeAttentionDot'
import { HOME_BAR_SLOTS, type HomeDestinationId } from './home-tab-order'
import { HOME_EASE_OUT, type HomeTabId } from './home-tabs'

const HOME_RAIL_TAB_HEIGHT = 56
/** Its tabs and More with the gaps between them; a shorter strip keeps the bar at the bottom. */
export const HOME_RAIL_MIN_HEIGHT =
  (HOME_BAR_SLOTS + 1) * HOME_RAIL_TAB_HEIGHT + HOME_BAR_SLOTS * spacing.sm

/** How far More's middle is from the bar's right edge, for what points at it. */
export const moreTabCenter = (barWidth: number): number =>
  spacing.xs + (barWidth - 2 * spacing.xs) / (HOME_BAR_SLOTS + 1) / 2

/** The destinations with something waiting on you. */
export type HomeTabBadges = Partial<Record<HomeDestinationId, boolean>>

export function useHomeTabLabels(): Record<HomeDestinationId, string> {
  const t = useMobileTranslation()
  return {
    bots: t('home.tabs.bots', 'Bots'),
    agents: t('home.tabs.sessions', 'Threads'),
    workspaces: t('homeSessions.segments.workspaces', 'Workspaces'),
    usage: t('home.tabs.usage', 'Usage'),
    activity: t('home.tabs.activity', 'Activity'),
    automations: t('home.tabs.automations', 'Automations'),
    tasks: t('home.sections.tasks', 'Tasks'),
    artifacts: t('home.more.artifacts', 'Artifacts')
  }
}

/** The first destinations in `order`, then More for the rest. */
export function MobileHomeTabBar(props: {
  order: readonly HomeDestinationId[]
  active: HomeTabId
  bottomInset: number
  /** More carries a dot for any it holds. */
  badges: HomeTabBadges
  moreOpen: boolean
  onSelect: (id: HomeDestinationId) => void
  onMore: () => void
  /** Stood on end in a side strip, where the bar would otherwise take a row from the lists. */
  rail?: boolean
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { rail = false } = props
  const labels = useHomeTabLabels()
  const inMore = props.order.slice(HOME_BAR_SLOTS)
  const tabs = props.order.slice(0, HOME_BAR_SLOTS)
  return (
    <View
      // Why lg: some Android tablets report a gesture inset smaller than the visible pill (#41969).
      style={
        rail
          ? styles.rail
          : [styles.bar, { paddingBottom: Math.max(props.bottomInset, spacing.lg) }]
      }
      // Android has no 'tabbar' role and crashes on mount; iOS keeps its tab-bar trait.
      accessibilityRole={Platform.OS === 'ios' ? 'tabbar' : 'tablist'}
    >
      {tabs.map((tab) => (
        <TabButton
          key={tab}
          icon={HOME_TAB_ICONS[tab]}
          label={labels[tab]}
          selected={tab === props.active && !props.moreOpen}
          rail={rail}
          badge={props.badges[tab] === true}
          onPress={() => props.onSelect(tab)}
        />
      ))}
      <TabButton
        icon={MoreIcon}
        label={t('home.tabs.more', 'More')}
        selected={props.moreOpen || inMore.some((id) => id === props.active)}
        expanded={props.moreOpen}
        rail={rail}
        badge={inMore.some((id) => props.badges[id])}
        onPress={props.onMore}
      />
    </View>
  )
}

function TabButton(props: {
  icon: (props: HomeTabIconProps) => React.JSX.Element
  label: string
  selected: boolean
  badge: boolean
  onPress: () => void
  /** Set when the tab opens a sheet rather than a page. */
  expanded?: boolean
  rail: boolean
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const Icon = props.icon
  const tint = props.selected ? colors.textPrimary : colors.textMuted
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={
        props.badge ? `${props.label}, ${t('agents.sections.needsYou', 'Needs you')}` : props.label
      }
      accessibilityState={{
        selected: props.selected,
        ...(props.expanded !== undefined && { expanded: props.expanded })
      }}
      onPress={props.onPress}
      // A tab is a button, so it dims while held; it never scales.
      style={({ pressed }) => [
        props.rail ? styles.railTab : styles.tab,
        pressFeedbackStyle('button', pressed, { fill: colors.translucentFill, reduceMotion: false })
      ]}
    >
      <View style={styles.icon}>
        <Icon size={24} color={tint} active={props.selected} />
        <TabBadge shown={props.badge} />
      </View>
      <Text style={[styles.label, { color: tint }]} numberOfLines={1}>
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
 * The dot on a tab: it fades in growing from 0.9 and fades out once nothing waits. Shared values, not
 * layout animations: the tab bar hides with display none under the keyboard, which a layout animation
 * would read as an unmount and a remount.
 */
function TabBadge({ shown }: { shown: boolean }) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  // Reduce Motion keeps the fade and drops the growth.
  const reduceMotion = useReduceMotion()
  // Seed from `shown` so a newly mounted overlay bar keeps existing badges steady instead of blinking them in.
  const progress = useSharedValue(shown ? 1 : 0)
  useEffect(() => {
    progress.set(
      withTiming(shown ? 1 : 0, {
        duration: shown ? BADGE_IN_MS : BADGE_OUT_MS,
        easing: HOME_EASE_OUT,
        reduceMotion: ReduceMotion.Never
      })
    )
  }, [progress, shown])
  // The page has no worklets transform, so it follows only the inputs named here.
  const style = useAnimatedStyle(
    () => ({
      opacity: progress.get(),
      transform: [
        { scale: reduceMotion ? 1 : BADGE_FROM_SCALE + (1 - BADGE_FROM_SCALE) * progress.get() }
      ]
    }),
    [progress, reduceMotion]
  )
  return (
    <Animated.View style={[styles.badgeAnchor, style]} pointerEvents="none">
      <HomeAttentionDot ringColor={colors.bgBase} />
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
  rail: { flex: 1, justifyContent: 'center', gap: spacing.sm },
  railTab: { height: HOME_RAIL_TAB_HEIGHT, alignItems: 'center', justifyContent: 'center', gap: 3 },
  icon: { width: 30, height: 26, alignItems: 'center', justifyContent: 'center' },
  // Reaches into the room beside it, so the longest name still fits a fifth of a 320 pt phone.
  label: { ...type.tabLabel, marginHorizontal: -6, maxWidth: '120%' },
  // On the glyph's top right corner.
  badgeAnchor: { position: 'absolute', top: -2, right: 0 },
  fill: { flex: 1 },
  hidden: { display: 'none' }
}))
