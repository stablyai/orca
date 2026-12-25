import { Settings } from 'lucide-react-native'
import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react'
import {
  Animated as ScrollAnimated,
  RefreshControl,
  StyleSheet,
  useWindowDimensions,
  View
} from 'react-native'
import Animated, {
  FadeIn,
  ReduceMotion,
  withTiming,
  type LayoutAnimationsValues
} from 'react-native-reanimated'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { MotionView } from '../../components/motion/css-transition'
import { peekSettledHostList } from '../../host-catalog/host-list-load-sharing'
import { spacing, type } from '../../theme/mobile-theme'
import { createPulseLoop } from '../../ui/motion/loop-motion'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { HostCatalogEntry } from '../../host-catalog/host-profile'
import { MobileHomeAppUpdateCard } from '../MobileHomeAppUpdateCard'
import { MobileHomeEmptyState } from '../MobileHomeEmptyState'
import { MobileHomeHostList } from '../MobileHomeHostList'
import { MobileHomeAppMoveBanner } from '../MobileHomeAppMoveBanner'
import {
  ACTIVE_ROW_HEIGHT,
  ACTIVE_ROWS_SHOWN,
  MobileHomeActiveAgents
} from '../MobileHomeActiveAgents'
import {
  recordFeedPreviewLayout,
  useDelayedReveal,
  useLatch,
  usePreviewLayout
} from '../feed-preview-layout'
import { homeListStylesSheet } from '../home-list-styles'
import { MobileHomeBots } from '../MobileHomeBots'
import { MobileHomeTasksSection } from '../MobileHomeTasksSection'
import { HOME_EASE_OUT } from './home-tabs'
import { MobileHomeTabHeader, useMobileHomeTabTitle } from './MobileHomeTabHeader'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { FeedSearch, type FeedSearchProps } from '../search/FeedSearch'

/** Home's first tab: bots, agents that need you or are working, the computers, and Tasks. */
export function MobileHomeFeedTab(
  props: FeedSearchProps & {
    bottomInset: number
    onSeeAllAgents: () => void
    onSeeAllBots: () => void
    onOpenHost: (host: HostCatalogEntry) => void
    onOpenHostActions: (host: HostCatalogEntry) => void
    onPairDesktop: () => void
    onPastePairingCode: (code: string) => void
    onOpenTasks: (hostId: string) => void
    onOpenSettings: () => void
  }
) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { data } = props
  const [refreshing, setRefreshing] = useState(false)
  const animate = useFeedMotion(props.active)
  const tabTitle = useMobileHomeTabTitle()
  const title = t('home.tabs.feed', 'Feed')
  // Settings lives here only, so it shows on every Feed state, pairing and loading included.
  const header = (
    <MobileHomeTabHeader
      title={title}
      tabTitle={tabTitle}
      trailing={
        <NavBarButton
          icon={Settings}
          accessibilityLabel={t('common.settings', 'Settings')}
          onPress={props.onOpenSettings}
        />
      }
    />
  )
  const catalogIn = data.hostCatalogLoaded
  // Each section settles once per launch; a later refresh or reconnect never brings placeholders back.
  const botsDone = useLatch(catalogIn && data.bots.firstListed)
  const activeDone = useLatch(catalogIn && !data.activePending)
  const pending = !catalogIn || !botsDone || !activeDone
  const revealed = useDelayedReveal(pending && props.active)
  const preview = usePreviewLayout(revealed)
  const { width, fontScale } = useWindowDimensions()
  const [peekedComputers] = useState(() => peekSettledHostList()?.catalog.length)
  const botsTotal = data.bots.rows.length
  useEffect(() => {
    if (botsDone) {
      recordFeedPreviewLayout({ botsTotal })
    }
  }, [botsDone, botsTotal])
  const pulse = revealed && props.active
  const botSlots = Math.min(preview.botsTotal ?? BOT_ROWS_SHOWN, BOT_ROWS_SHOWN)
  const activeHeights = useMemo(() => {
    const last = preview.active
    const fits = last?.width === width && last.fontScale === fontScale
    const heights = fits && last.heights.length > 0 ? last.heights : null
    const rows = last ? Math.max(1, Math.min(last.count, ACTIVE_ROWS_SHOWN)) : ACTIVE_ROWS_SHOWN
    return heights ?? Array.from({ length: rows }, () => ACTIVE_ROW_HEIGHT)
  }, [preview.active, width, fontScale])
  const botsShown = Math.min(botsTotal, BOT_ROWS_SHOWN)
  const botsMissing = botsDone ? 0 : Math.max(0, botSlots - botsShown)
  const botsPlaceholder = useMemo(
    () =>
      botsMissing === 0 ? null : (
        <FeedSkeletonRows
          kind="bots"
          heights={Array.from({ length: botsMissing }, () => BOT_ROW_HEIGHT)}
          card={botsShown === 0}
          revealed={revealed}
          pulse={pulse}
        />
      ),
    [botsMissing, botsShown, revealed, pulse]
  )
  const activeShown = Math.min(data.activeAgents.length, ACTIVE_ROWS_SHOWN)
  const activePlaceholder = useMemo(
    () =>
      activeDone ? null : (
        <FeedSkeletonRows
          kind="active"
          heights={activeHeights.slice(activeShown)}
          card={activeShown === 0}
          revealed={revealed}
          pulse={pulse}
        />
      ),
    [activeDone, activeHeights, activeShown, revealed, pulse]
  )
  // An unpaired phone never flashes placeholders: they wait for a computer the phone last knew.
  const expectedComputers = peekedComputers ?? preview.computerCount ?? 0
  if (!catalogIn && expectedComputers === 0) {
    return header
  }
  if (catalogIn && data.hostCatalog.length === 0) {
    return (
      <>
        {header}
        <MobileHomeEmptyState
          contentMaxWidth={contentMaxWidth}
          isWideLayout={isWideLayout}
          hostsRead={data.hostCatalogAuthoritative}
          onScanCode={props.onPairDesktop}
          onPasteCode={props.onPastePairingCode}
        />
      </>
    )
  }
  // Pull to refresh reads every connected computer's agents and workspaces again.
  const refresh = () => {
    setRefreshing(true)
    void data.refreshAgents().finally(() => setRefreshing(false))
  }
  const hasBots = botsTotal > 0 || (!botsDone && botSlots > 0)
  return (
    <>
      {header}
      <FeedSearch {...props}>
        <ScrollAnimated.ScrollView
          {...tabTitle.scrollProps}
          contentContainerStyle={[
            { paddingBottom: props.bottomInset + props.barHeight },
            isWideLayout && { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }
          ]}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={refresh}
              tintColor={colors.textSecondary}
              colors={[colors.textSecondary]}
            />
          }
        >
          <FeedMotionContext value={animate}>
            <FeedSection>
              <MobileHomeAppMoveBanner />
            </FeedSection>
            {/* Stays mounted when empty, so a placeholder that settles to no bots eases shut. */}
            <FeedSection hold={!botsDone}>
              <MobileHomeBots
                rows={data.bots.rows}
                pending={!botsDone}
                lastTotal={preview.botsTotal}
                placeholder={botsPlaceholder}
                onOpen={props.onOpenBot}
                onSeeAll={props.onSeeAllBots}
              />
            </FeedSection>
            <FeedSection hold={!activeDone}>
              <MobileHomeActiveAgents
                rows={data.activeAgents}
                pending={!activeDone}
                placeholder={activePlaceholder}
                hosts={data.sortedHosts}
                handlers={props.agentHandlers}
                first={!hasBots}
                onSeeAll={props.onSeeAllAgents}
              />
            </FeedSection>
            <FeedSection>
              <MobileHomeHostList
                placeholderHidden={!revealed}
                placeholder={
                  catalogIn ? null : (
                    <FeedSkeletonRows
                      kind="computers"
                      heights={Array.from(
                        { length: Math.min(expectedComputers, COMPUTER_ROWS_SHOWN) },
                        () => COMPUTER_ROW_HEIGHT
                      )}
                      revealed={revealed}
                      pulse={pulse}
                    />
                  )
                }
                autoConnectHostIds={data.autoConnectHostIds}
                first={false}
                hostAttempts={data.hostAttempts}
                hostLastConnected={data.hostLastConnected}
                hostConnections={data.hostConnections}
                hosts={data.sortedHostCatalog}
                hostStates={data.hostStates}
                needsYouByHost={data.needsYouByHost}
                worktreeInfo={data.worktreeInfo}
                onOpen={props.onOpenHost}
                onOpenActions={props.onOpenHostActions}
                onPairDesktop={props.onPairDesktop}
              />
              <MobileHomeTasksSection
                connectedHosts={data.connectedHosts}
                onOpen={props.onOpenTasks}
              />
              <MobileHomeAppUpdateCard />
            </FeedSection>
          </FeedMotionContext>
        </ScrollAnimated.ScrollView>
      </FeedSearch>
    </>
  )
}

const SECTION_MOVE_MS = 220

// LinearTransition's glide, written out: the native bundle leaves Reanimated's transition presets out.
function sectionLayout(values: LayoutAnimationsValues) {
  'worklet'
  const timing = { duration: SECTION_MOVE_MS, easing: HOME_EASE_OUT }
  return {
    initialValues: { originY: values.currentOriginY, height: values.currentHeight },
    animations: {
      originY: withTiming(values.targetOriginY, timing),
      height: withTiming(values.targetHeight, timing)
    }
  }
}
// Reduce Motion keeps this fade (the glide is what it drops), so Reanimated mustn't skip it.
const SECTION_ENTERING = FadeIn.duration(180).easing(HOME_EASE_OUT).reduceMotion(ReduceMotion.Never)

/** Whether Feed's sections animate: only while Feed is the shown tab, from its second frame. */
const FeedMotionContext = createContext(false)

/**
 * Hidden tabs are display none, which removes their native views, and Reanimated reads that as an
 * unmount: animating then would fade ghosts over the next tab and drop the glide. So sections animate
 * only while Feed shows, starting a frame after it does, so coming back (or first opening) never
 * replays an entrance.
 */
function useFeedMotion(active: boolean): boolean {
  const [animate, setAnimate] = useState(false)
  useEffect(() => {
    if (!active) {
      setAnimate(false)
      return undefined
    }
    const frame = requestAnimationFrame(() => setAnimate(true))
    return () => cancelAnimationFrame(frame)
  }, [active])
  return active && animate
}

/** A Feed section that fades in as agents start, while the ones below glide to their place; one
 *  that goes simply leaves, as an exit animation would outlive a tab switch. While `hold`, it keeps
 *  its first height, so partial arrivals move nothing and the settle eases once. */
function FeedSection({ children, hold = false }: { children: ReactNode; hold?: boolean }) {
  const styles = useThemedStyles(stylesSheet)
  const animate = useContext(FeedMotionContext)
  // Reduce Motion: the fade stays; nothing slides.
  const reduceMotion = useReduceMotion()
  const [held, setHeld] = useState<number | null>(null)
  return (
    <Animated.View
      style={[styles.content, hold && held !== null && { minHeight: held }]}
      onLayout={
        hold && held === null ? (event) => setHeld(event.nativeEvent.layout.height) : undefined
      }
      entering={animate ? SECTION_ENTERING : undefined}
      layout={animate && !reduceMotion ? sectionLayout : undefined}
    >
      {children}
    </Animated.View>
  )
}

const FEED_PULSE = createPulseLoop({ duration: 1200, minOpacity: 0.55 })
const BOT_ROWS_SHOWN = 3
const COMPUTER_ROWS_SHOWN = 2
const BOT_ROW_HEIGHT = 64
const COMPUTER_ROW_HEIGHT = 60
// Bots' dividers start at the title, past the 32 pt picture; agent and computer rows at their text.
const BOT_DIVIDER_INSET = spacing.lg + 32 + spacing.md

/**
 * Quiet stand-ins at each section's real row heights and leading shapes: a picture tile for bots, a
 * state dot for agents, a connection dot for computers. Hairlines sit where the real rows put theirs.
 */
export function FeedSkeletonRows(props: {
  kind: 'bots' | 'active' | 'computers'
  heights: readonly number[]
  /** Draws its own card: no real row shares it. */
  card?: boolean
  /** No bot hairlines, as in the Bots tab. */
  plain?: boolean
  revealed: boolean
  pulse: boolean
}) {
  const styles = useThemedStyles(skeletonSheet)
  const listStyles = useThemedStyles(homeListStylesSheet)
  const reduceMotion = useReduceMotion()
  if (props.heights.length === 0) {
    return null
  }
  const { kind } = props
  return (
    <MotionView
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        props.card && listStyles.group,
        !props.revealed ? styles.reserved : props.pulse && !reduceMotion ? FEED_PULSE : null
      ]}
    >
      {props.heights.map((height, at) => (
        <Fragment key={at}>
          {kind === 'active' && (at > 0 || !props.card) ? (
            <View style={listStyles.separator} />
          ) : null}
          <View style={[kind === 'bots' ? styles.botRow : styles.row, { height }]}>
            {kind === 'bots' && !props.plain && (at > 0 || !props.card) ? (
              <View style={styles.botDivider} />
            ) : null}
            {kind === 'bots' ? (
              <View style={styles.tile} />
            ) : (
              <View style={listStyles.status}>
                <View style={kind === 'active' ? styles.stateDot : styles.connectionDot} />
              </View>
            )}
            <View style={kind === 'bots' ? styles.botText : styles.text}>
              <View style={styles.titleLine}>
                <View style={styles.titleBar} />
              </View>
              <View style={[styles.subtitleLine, kind === 'active' && styles.activeSubtitle]}>
                <View style={styles.subtitleBar} />
              </View>
            </View>
          </View>
          {kind === 'computers' ? <View style={listStyles.separator} /> : null}
        </Fragment>
      ))}
    </MotionView>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  content: { paddingHorizontal: spacing.lg }
}))

const skeletonSheet = themedStyleSheet((colors) => ({
  reserved: { opacity: 0 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md, paddingLeft: spacing.lg },
  botRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg
  },
  botDivider: {
    position: 'absolute',
    top: 0,
    right: 0,
    left: BOT_DIVIDER_INSET,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator
  },
  tile: { width: 32, height: 32, borderRadius: 8, backgroundColor: colors.translucentFill },
  // A 12 pt agent state or 8 pt connection dot.
  stateDot: { width: 12, height: 12, borderRadius: 6, backgroundColor: colors.translucentFill },
  connectionDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.translucentFill },
  text: { flex: 1, paddingTop: 9 },
  botText: { flex: 1 },
  titleLine: { height: type.rowTitle.lineHeight, justifyContent: 'center' },
  subtitleLine: {
    height: type.rowSubtitle.lineHeight,
    marginTop: spacing.xxs,
    justifyContent: 'center'
  },
  activeSubtitle: { marginTop: 3 },
  titleBar: { width: '60%', height: 12, borderRadius: 6, backgroundColor: colors.translucentFill },
  subtitleBar: {
    width: '40%',
    height: 10,
    borderRadius: 6,
    backgroundColor: colors.translucentFill
  }
}))
