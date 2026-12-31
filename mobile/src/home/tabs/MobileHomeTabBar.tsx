import { Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import { useEffect, useState, type ReactNode } from 'react'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { AgentSpinnerActiveContext } from '../../agents/presentation/agent-spinner-visibility'
import { pressFeedbackStyle } from '../../components/controls/press-feedback'
import { CountBadge } from '../../components/feedback/CountBadge'
import { GLASS_ON, glassSurface } from '../../components/glass/glass-surface'
import { LensBar } from '../../components/glass/LensBar'
import type { LensLook } from '../../components/glass/lens-bar-shared'
import { SecondTabTapsContext, type SecondTabTaps } from '../../components/nav-bar/second-tab-tap'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { NavRailTab } from '../../layout/nav-rail-scope'
import { useSideRailButton } from '../../layout/side-rail-button-size'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { hostOs } from '../../platform/host-os'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useCappedType } from '../../theme/use-capped-type'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { HOME_TAB_ICONS, MoreIcon, type HomeTabIconProps } from './home-tab-icons'
import { HOME_BAR_SLOTS, type HomeDestinationId } from './home-tab-order'
import { HOME_EASE_OUT, type HomeBarItemId, type HomeTabId } from './home-tabs'

const BAR_HEIGHT = 62
const BAR_PADDING = spacing.xs
const BAR_SIDE_INSET = 20
// Apple's pill is wider than its tab, so neighbours share the space between them.
const PILL_BLEED = 4
// iOS floats a bar into the home indicator's space; Android's navigation bar takes taps, so stay clear.
const IOS_INDICATOR_OVERLAP = 13

/** The gap under the floating bar. */
function barBottomGap(bottomInset: number): number {
  // Why lg: some Android tablets report a gesture inset smaller than the visible pill (#41969).
  return Math.max(
    hostOs() === 'ios' ? bottomInset - IOS_INDICATOR_OVERLAP : bottomInset + spacing.xs,
    spacing.lg
  )
}
/** The floating bar and the gap under it, before it has been laid out. */
export const homeTabBarHeight = (bottomInset: number): number =>
  BAR_HEIGHT + barBottomGap(bottomInset)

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
  const selectTab = (index: number) => {
    const tab = tabs[index]
    if (tab === undefined) {
      props.onMore()
    } else {
      props.onSelect(tab)
    }
  }
  const selectedInBar = props.moreOpen ? -1 : tabs.indexOf(props.active)
  const buttons = ({ inLens, lifted, zoom }: LensLook) => (
    <>
      {tabs.map((tab, index) => (
        <TabButton
          key={tab}
          icon={HOME_TAB_ICONS[tab]}
          label={shortLabels[tab] ?? labels[tab]}
          fullLabel={labels[tab]}
          selected={index === selectedInBar}
          tinted={inLens || (index === selectedInBar && !lifted)}
          copy={inLens}
          zoom={zoom}
          rail={rail}
          badge={props.badges[tab] ?? 0}
          onPress={() => props.onSelect(tab)}
        />
      ))}
      <TabButton
        icon={MoreIcon}
        label={t('home.tabs.more', 'More')}
        selected={props.moreOpen || inMore.some((id) => id === props.active)}
        tinted={inLens || (selectedInBar === -1 && !lifted)}
        copy={inLens}
        zoom={zoom}
        expanded={props.moreOpen}
        rail={rail}
        badge={Math.max(askedInMore, ...countsInMore)}
        onPress={props.onMore}
      />
    </>
  )
  // Android has no 'tabbar' role and crashes on mount; iOS keeps its tab-bar trait.
  const role = Platform.OS === 'ios' ? 'tabbar' : 'tablist'
  if (rail) {
    return <RailCapsule role={role}>{buttons({ inLens: false, lifted: false })}</RailCapsule>
  }
  return (
    <View
      pointerEvents="box-none"
      style={[styles.floating, { paddingBottom: barBottomGap(props.bottomInset) }]}
    >
      <View style={styles.barSlot} pointerEvents="box-none">
        <LensBar
          style={styles.bar}
          accessibilityRole={role}
          count={tabs.length + 1}
          selected={selectedInBar === -1 ? tabs.length : selectedInBar}
          onPick={selectTab}
          chases
          padding={BAR_PADDING}
          bleed={PILL_BLEED}
        >
          {buttons}
        </LensBar>
      </View>
    </View>
  )
}

function RailCapsule({ role, children }: { role: 'tabbar' | 'tablist'; children: ReactNode }) {
  const styles = useThemedStyles(stylesSheet)
  const { gap } = useSideRailButton()
  return (
    <View style={[styles.rail, { gap }]} accessibilityRole={role}>
      {children}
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
  /** In the accent: the picked tab, and every tab seen through the lens. */
  tinted: boolean
  /** The lens's picture of the tab: it shows, and nothing else. */
  copy: boolean
  zoom?: number
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  // As iOS's own bar: larger text grows the screen, never these.
  const labelType = useCappedType(type.tabLabel, 1)
  const reduceMotion = useReduceMotion()
  const railButton = useSideRailButton()
  const Icon = props.icon
  const { zoom = 1, fullLabel = props.label } = props
  const tint = props.tinted ? colors.accentBlue : colors.textPrimary
  const face = (
    <>
      <View style={[styles.icon, zoom !== 1 && { width: 30 * zoom, height: 27 * zoom }]}>
        <Icon size={26 * zoom} color={tint} active />
        <TabBadge count={props.badge} />
      </View>
      {/* The strip is as narrow as one icon, so there the names are for screen readers only. */}
      {props.rail ? null : (
        <Text
          style={[
            labelType,
            zoom !== 1 && {
              fontSize: labelType.fontSize * zoom,
              lineHeight: labelType.lineHeight * zoom
            },
            { color: tint }
          ]}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.85}
        >
          {props.label}
        </Text>
      )}
    </>
  )
  if (props.copy) {
    return (
      <View style={styles.tab} aria-hidden>
        {face}
      </View>
    )
  }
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
        // The lens answers a touch on the bar; without one the tab dims.
        (props.rail || reduceMotion || (Platform.OS === 'web' && !GLASS_ON)) &&
          pressFeedbackStyle('button', pressed, {
            fill: colors.translucentFill,
            reduceMotion: false
          })
      ]}
    >
      {face}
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
  return (
    <View style={props.visible ? styles.fill : styles.hidden}>
      <SecondTabTapsContext value={props.secondTaps}>
        <AgentSpinnerActiveContext value={props.spinnerActive}>
          <NavRailTab shown={props.visible}>{props.children}</NavRailTab>
        </AgentSpinnerActiveContext>
      </SecondTabTapsContext>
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
      <CountBadge
        count={shown ? count : lastCount}
        ringColor={GLASS_ON ? undefined : colors.sheetGroup}
      />
    </Animated.View>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  floating: { paddingHorizontal: BAR_SIDE_INSET, alignItems: 'center' },
  barSlot: { width: '100%', maxWidth: 480 },
  bar: {
    height: BAR_HEIGHT,
    padding: BAR_PADDING,
    borderRadius: BAR_HEIGHT / 2,
    ...glassSurface('control', scheme, {
      backgroundColor: colors.sheetGroup,
      // A ring, not a border, which would shift the pill; lighter than the bar in dark mode, as its edge should be.
      boxShadow: `0px 0px 0px 1px ${scheme === 'dark' ? 'rgba(255, 255, 255, 0.2)' : colors.composerBorder}, 0px 6px 20px rgba(0, 0, 0, ${scheme === 'dark' ? 0.4 : 0.12})`
    })
  },
  tab: {
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1
  },
  rail: {
    borderRadius: radii.button,
    ...glassSurface('bar', scheme, {
      backgroundColor: colors.sheetGroup,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.composerBorder
    })
  },
  railTab: {
    borderRadius: radii.button,
    alignItems: 'center',
    justifyContent: 'center'
  },
  railTabPicked: { backgroundColor: colors.translucentFill },
  icon: { width: 30, height: 27, alignItems: 'center', justifyContent: 'center' },
  // Over the glyph's shoulder and inside the bar's edge, also once the lens enlarges it.
  badgeAnchor: { position: 'absolute', top: -4, left: 21, right: -41, alignItems: 'flex-start' },
  fill: { flex: 1 },
  hidden: { display: 'none' }
}))
