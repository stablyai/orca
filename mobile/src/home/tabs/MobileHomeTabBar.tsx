import { Platform, Pressable, StyleSheet, Text, View, type HostInstance } from 'react-native'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { AgentSpinnerActiveContext } from '../../agents/presentation/agent-spinner-visibility'
import { pressFeedbackStyle } from '../../components/controls/press-feedback'
import { CountBadge } from '../../components/feedback/CountBadge'
import { SecondTabTapsContext, type SecondTabTaps } from '../../components/nav-bar/second-tab-tap'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { NavRailTab } from '../../layout/nav-rail-scope'
import { useSideRailButton } from '../../layout/side-rail-button-size'
import { RouteShownContext, useRouteShown } from '../../navigation/route-shown'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useCappedType } from '../../theme/use-capped-type'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { HOME_TAB_ICONS, MoreIcon, type HomeTabIconProps } from './home-tab-icons'
import { HOME_BAR_SLOTS, type HomeDestinationId } from './home-tab-order'
import { HOME_EASE_OUT, type HomeBarItemId, type HomeTabId } from './home-tabs'

/** Five labels share the phone's width. */
const LABEL_MAX_TEXT_SCALE = 1.2

export type HomeTabBadges = Partial<Record<HomeBarItemId, number>>

export function useHomeTabLabels(): Record<HomeBarItemId, string> {
  const t = useMobileTranslation()
  return {
    feed: t('home.tabs.feed', 'Feed'),
    bots: t('home.tabs.bots', 'Bots'),
    agents: t('home.tabs.sessions', 'Threads'),
    fleet: t('home.tabs.fleet', 'Fleet'),
    workspaces: t('homeSessions.segments.workspaces', 'Workspaces'),
    usage: t('home.tabs.usage', 'Usage'),
    activity: t('home.tabs.activity', 'Activity'),
    automations: t('home.tabs.automations', 'Automations'),
    tasks: t('home.sections.tasks', 'Tasks'),
    artifacts: t('home.more.artifacts', 'Artifacts')
  }
}

/** Feed, the first three destinations in `order`, then More for the rest. */
export function MobileHomeTabBar(props: {
  order: readonly HomeDestinationId[]
  active: HomeTabId
  bottomInset: number
  /** Things that need you, per destination; More carries those it holds. */
  badges: HomeTabBadges
  moreOpen: boolean
  onSelect: (id: HomeBarItemId) => void
  onMore: () => void
  /** Stood on end in a side strip, where the bar would otherwise take a row from the lists. */
  rail?: boolean
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { rail = false } = props
  const labels = useHomeTabLabels()
  // A tab holds about ten letters, so the longest names have a shorter one here.
  const shortLabels: Partial<typeof labels> = {
    workspaces: t('home.tabBar.workspaces', 'Workspaces'),
    activity: t('home.tabBar.activity', 'Activity'),
    automations: t('home.tabBar.automations', 'Automations'),
    artifacts: t('home.tabBar.artifacts', 'Artifacts')
  }
  const inMore = props.order.slice(HOME_BAR_SLOTS)
  const tabs: HomeBarItemId[] = ['feed', ...props.order.slice(0, HOME_BAR_SLOTS)]
  const countsInMore = inMore.map((id) => props.badges[id] ?? 0).filter((count) => count > 0)
  // Threads and Bots both count a bot's chat; Activity counts every ask once, so it stands in for a sum.
  const askedInMore = countsInMore.length > 1 ? (props.badges.activity ?? 0) : 0
  const railGap = useSideRailButton().gap
  return (
    <View
      // Why lg: some Android tablets report a gesture inset smaller than the visible pill (#41969).
      style={
        rail
          ? [styles.rail, { gap: railGap }]
          : [styles.bar, { paddingBottom: Math.max(props.bottomInset, spacing.lg) }]
      }
      // Android has no 'tabbar' role and crashes on mount; iOS keeps its tab-bar trait.
      accessibilityRole={Platform.OS === 'ios' ? 'tabbar' : 'tablist'}
    >
      {tabs.map((tab) => (
        <TabButton
          key={tab}
          icon={HOME_TAB_ICONS[tab]}
          label={shortLabels[tab] ?? labels[tab]}
          fullLabel={labels[tab]}
          selected={tab === props.active && !props.moreOpen}
          rail={rail}
          badge={props.badges[tab] ?? 0}
          onPress={() => props.onSelect(tab)}
        />
      ))}
      <TabButton
        icon={MoreIcon}
        label={t('home.tabs.more', 'More')}
        selected={props.moreOpen || inMore.some((id) => id === props.active)}
        expanded={props.moreOpen}
        rail={rail}
        badge={Math.max(askedInMore, ...countsInMore)}
        onPress={props.onMore}
      />
    </View>
  )
}

function TabButton(props: {
  icon: (props: HomeTabIconProps) => React.JSX.Element
  label: string
  /** What a screen reader says when the label is a short form. */
  fullLabel?: string
  selected: boolean
  badge: number
  onPress: () => void
  /** Set when the tab opens a sheet rather than a page. */
  expanded?: boolean
  rail: boolean
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const label = useCappedType(type.tabLabel, LABEL_MAX_TEXT_SCALE)
  const Icon = props.icon
  const { fullLabel = props.label } = props
  const railButton = useSideRailButton()
  const tint = props.selected
    ? props.rail
      ? colors.accentBlue
      : colors.textPrimary
    : props.rail
      ? colors.textPrimary
      : colors.textMuted
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={props.badge > 0 ? `${fullLabel}, ${props.badge}` : fullLabel}
      accessibilityState={{
        selected: props.selected,
        ...(props.expanded !== undefined && { expanded: props.expanded })
      }}
      // The page drops accessibilityState.selected without emitting aria-selected; set both.
      aria-selected={props.selected}
      onPress={props.onPress}
      // A tab is a button, so it dims while held; it never scales.
      style={({ pressed }) => [
        props.rail
          ? [styles.railTab, { width: railButton.size, height: railButton.size }]
          : styles.tab,
        props.rail && props.selected && styles.railTabPicked,
        pressFeedbackStyle('button', pressed, { fill: colors.translucentFill, reduceMotion: false })
      ]}
    >
      <View style={styles.icon}>
        <Icon size={24} color={tint} active={props.selected} />
        <TabBadge count={props.badge} ringColor={props.rail ? colors.sheetGroup : colors.bgBase} />
      </View>
      {/* The strip is as narrow as one icon, so there the names are for screen readers only. */}
      {props.rail ? null : (
        <Text
          style={[label, { color: tint }]}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.85}
        >
          {props.label}
        </Text>
      )}
    </Pressable>
  )
}

export function HomeTabPane(props: {
  visible: boolean
  spinnerActive: boolean
  secondTaps: SecondTabTaps | null
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const paneRef = useRef<HostInstance>(null)
  const shown = useRouteShown() && props.visible
  const keepLaidOut = Platform.OS === 'web'
  useLayoutEffect(() => {
    if (!keepLaidOut) {
      return
    }
    const node: unknown = paneRef.current
    if (typeof HTMLElement !== 'undefined' && node instanceof HTMLElement) {
      node.inert = !props.visible
    }
  }, [keepLaidOut, props.visible])
  return (
    <View
      ref={paneRef}
      style={
        keepLaidOut
          ? [styles.webPane, props.visible ? null : styles.webHidden]
          : props.visible
            ? styles.fill
            : styles.hidden
      }
      pointerEvents={keepLaidOut ? (props.visible ? 'auto' : 'none') : undefined}
      aria-hidden={keepLaidOut ? !props.visible : undefined}
    >
      <RouteShownContext value={shown}>
        <SecondTabTapsContext value={props.secondTaps}>
          <AgentSpinnerActiveContext value={props.spinnerActive}>
            <NavRailTab shown={props.visible}>{props.children}</NavRailTab>
          </AgentSpinnerActiveContext>
        </SecondTabTapsContext>
      </RouteShownContext>
    </View>
  )
}

const BADGE_IN_MS = 150
const BADGE_OUT_MS = 120
const BADGE_FROM_SCALE = 0.9

/**
 * Needs-you count on a tab: it fades in growing from 0.9, fades out when the count reaches 0, and
 * stays still while the count changes.
 */
function TabBadge({ count, ringColor }: { count: number; ringColor: string }) {
  const styles = useThemedStyles(stylesSheet)
  // Reduce Motion keeps the fade and drops the growth.
  const reduceMotion = useReduceMotion()
  const shown = count > 0
  // The count it fades out with once it reaches 0.
  const [lastCount, setLastCount] = useState(count)
  if (shown && count !== lastCount) {
    setLastCount(count)
  }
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
      <CountBadge count={shown ? count : lastCount} ringColor={ringColor} />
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
    minWidth: 0,
    minHeight: 44,
    paddingHorizontal: 2,
    alignItems: 'center',
    gap: 3,
    paddingTop: 2
  },
  rail: {
    borderRadius: radii.pill,
    backgroundColor: colors.sheetGroup,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.composerBorder
  },
  railTab: {
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  railTabPicked: { backgroundColor: colors.translucentFill },
  icon: { width: 30, height: 26, alignItems: 'center', justifyContent: 'center' },
  // The pill starts 3 pt right of the glyph's centre and rises 5 pt over its top, so the glyph stays readable;
  // the anchor offsets the 2 pt ring and runs past the 30 pt icon box so "99+" never wraps.
  badgeAnchor: {
    position: 'absolute',
    top: -6,
    left: 16,
    right: -36,
    alignItems: 'flex-start'
  },
  fill: { flex: 1 },
  hidden: { display: 'none' },
  webPane: { ...StyleSheet.absoluteFill },
  // Keep hidden web panes laid out so lists and AutoHeight do not measure as zero on return.
  webHidden: {
    opacity: 0,
    ...Platform.select({ web: { visibility: 'hidden', contentVisibility: 'hidden' } })
  }
}))
