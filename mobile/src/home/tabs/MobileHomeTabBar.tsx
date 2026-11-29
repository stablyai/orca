import { Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import Animated, { FadeIn, FadeOut, withTiming } from 'react-native-reanimated'
import { pressFeedbackStyle } from '../../components/controls/press-feedback'
import { NavBarBadge } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { HOME_TAB_ICONS, type HomeTabIconProps } from './home-tab-icons'
import { HOME_EASE_OUT, type HomeTabId } from './home-tabs'

export const HOME_TAB_BAR_HEIGHT = 52

export function MobileHomeTabBar(props: {
  tabs: readonly HomeTabId[]
  active: HomeTabId
  bottomInset: number
  /** Agents that need you; shown on Agents. */
  agentsBadge: number
  /** Bots' Needs you items; shown on Bots. */
  botsBadge: number
  onSelect: (tab: HomeTabId) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const labels: Record<HomeTabId, string> = {
    feed: t('home.tabs.feed', 'Feed'),
    bots: t('home.tabs.bots', 'Bots'),
    agents: t('home.tabs.agents', 'Agents'),
    usage: t('home.tabs.usage', 'Usage'),
    automations: t('home.tabs.automations', 'Automations')
  }
  const badges: Partial<Record<HomeTabId, number>> = {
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
    </View>
  )
}

function TabButton(props: {
  icon: (props: HomeTabIconProps) => React.JSX.Element
  label: string
  selected: boolean
  badge: number
  onPress: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const Icon = props.icon
  const tint = props.selected ? colors.textPrimary : colors.textMuted
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={props.badge > 0 ? `${props.label}, ${props.badge}` : props.label}
      accessibilityState={{ selected: props.selected }}
      onPress={props.onPress}
      // A tab is a button, so it dims while held; it never scales.
      style={({ pressed }) => [
        styles.tab,
        pressFeedbackStyle('button', pressed, { fill: colors.translucentFill, reduceMotion: false })
      ]}
    >
      <View style={styles.icon}>
        <Icon size={24} color={tint} active={props.selected} />
        {props.badge > 0 ? <TabBadge count={props.badge} /> : null}
      </View>
      <Text style={[styles.label, { color: tint }]} numberOfLines={1}>
        {props.label}
      </Text>
    </Pressable>
  )
}

const BADGE_IN_MS = 150
const BADGE_OUT_MS = 120
const BADGE_FROM_SCALE = 0.9

// Grows from 0.9 as it fades in; no overshoot, since nothing the user did threw it.
function badgeEntering() {
  'worklet'
  const timing = { duration: BADGE_IN_MS, easing: HOME_EASE_OUT }
  return {
    initialValues: { opacity: 0, transform: [{ scale: BADGE_FROM_SCALE }] },
    animations: {
      opacity: withTiming(1, timing),
      transform: [{ scale: withTiming(1, timing) }]
    }
  }
}
const BADGE_ENTERING_REDUCED = FadeIn.duration(BADGE_IN_MS).easing(HOME_EASE_OUT)
const BADGE_EXITING = FadeOut.duration(BADGE_OUT_MS).easing(HOME_EASE_OUT)

/** Needs-you count on a tab: it arrives once and stays still while the count changes. */
function TabBadge({ count }: { count: number }) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const reduceMotion = useReduceMotion()
  return (
    <Animated.View
      style={styles.badgeAnchor}
      pointerEvents="none"
      entering={reduceMotion ? BADGE_ENTERING_REDUCED : badgeEntering}
      exiting={BADGE_EXITING}
    >
      <NavBarBadge
        count={count}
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
  // Over the glyph's top-right shoulder, where the old badge sat.
  badgeAnchor: { position: 'absolute', top: -spacing.xs, left: 20 },
  badge: { position: 'relative', top: 0, right: 0 }
}))
