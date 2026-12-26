import { Settings } from 'lucide-react-native'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react'
import { Animated as ScrollAnimated, RefreshControl } from 'react-native'
import Animated, {
  FadeIn,
  ReduceMotion,
  withTiming,
  type LayoutAnimationsValues
} from 'react-native-reanimated'
import { rowWorks } from '../../agents/agent-list-rows'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { peekSettledHostList } from '../../host-catalog/host-list-load-sharing'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { HostCatalogEntry } from '../../host-catalog/host-profile'
import { MobileHomeAppUpdateCard } from '../MobileHomeAppUpdateCard'
import { MobileHomeEmptyState } from '../MobileHomeEmptyState'
import { MobileHomeHostList } from '../MobileHomeHostList'
import { MobileHomeAppMoveBanner } from '../MobileHomeAppMoveBanner'
import { FeedSkeletonRows } from './FeedSkeletonRows'
import { FEED_WORKING_SHOWN, MobileHomeFeedAgents } from '../MobileHomeFeedAgents'
import { MobileHomeBotStrip } from '../bots/MobileHomeBotStrip'
import { homeBotSettingsTarget } from '../bots/home-bot-row-settings'
import type { HomeBotRow } from '../bots/home-bot-rows'
import { useBotSettingsMenu } from '../../bots/settings/use-bot-settings-menu'
import { useHomeBotFaces } from '../bots/use-home-bot-pins'
import {
  recordFeedPreviewLayout,
  useDelayedReveal,
  useLatch,
  usePreviewLayout,
  useWaitOver
} from '../feed-preview-layout'
import { HOME_EASE_OUT } from './home-tabs'
import { MobileHomeTabHeader, useMobileHomeTabTitle } from './MobileHomeTabHeader'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { FeedSearch, type FeedSearchProps } from '../search/FeedSearch'

/** Home's first tab: the bots strip, what needs you and what's working, then the computers. */
export function MobileHomeFeedTab(
  props: FeedSearchProps & {
    bottomInset: number
    onSeeAllAgents: () => void
    onSeeAllBots: () => void
    onSeeAllAsks: () => void
    onOpenHost: (host: HostCatalogEntry) => void
    onOpenHostActions: (host: HostCatalogEntry) => void
    onRemoveHost: (host: HostCatalogEntry) => void
    onPairDesktop: () => void
    onPastePairingCode: (code: string) => void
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
  // Feed's one menu for a long-pressed bot, the strip's or a search's, found again among its rows.
  // A search's leaves the search as its Settings open, as a tap on the found bot does.
  const settingsMenu = useBotSettingsMenu((pressed: { row: HomeBotRow; leave?: () => void }) => {
    const target = homeBotSettingsTarget(data.bots.rows, pressed.row.key, props.onOpenBot)
    const leave = pressed.leave
    return target && leave
      ? {
          ...target,
          open: () => {
            leave()
            target.open()
          }
        }
      : target
  })
  const showMenu = settingsMenu.show
  const showBotMenu = useCallback(
    (row: HomeBotRow, leave?: () => void) => showMenu({ row, leave }),
    [showMenu]
  )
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
  const { asks, askingBotIds, unfetchedAsks, unfetchedBots, unfetchedItemsByBot, loading } =
    data.needsYou
  const asksLoading = !botsDone || loading
  // Ready chats render immediately without waiting on bot item reads; FeedSection keeps its last
  // settled height until bot asks also settle (or the wait ends) so Computers never jumps twice.
  const hasReadyContent =
    asks.length > 0 || data.activeAgents.some((row) => rowWorks(row, data.agentList.now))
  const waitOver = useWaitOver(activeDone, ASKS_WAIT_MS)
  const asksSettled = useLatch(activeDone && (!asksLoading || waitOver))
  const agentsDone = useLatch(activeDone && (hasReadyContent || asksSettled))
  const revealed = useDelayedReveal((!agentsDone || !botsDone) && props.active)
  const preview = usePreviewLayout(revealed)
  const [peekedComputers] = useState(() => peekSettledHostList()?.catalog.length)
  const botsTotal = data.bots.rows.length
  const faces = useHomeBotFaces(data.bots, askingBotIds)
  useEffect(() => {
    if (botsDone) {
      recordFeedPreviewLayout({ botsTotal })
    }
  }, [botsDone, botsTotal])
  const pulse = revealed && props.active
  // Bots not read yet keep the strip's room, as many as the last launch had.
  const botPlaceholders = botsDone
    ? 0
    : Math.max(0, Math.min(preview.botsTotal ?? BOT_TILES_GUESS, BOT_TILES_GUESS) - botsTotal)
  // As many rows as the section last held, so the swap to real ones moves nothing below.
  const agentsHeight = preview.agentsHeight
  const skeletonRows = agentsHeight
    ? Math.min(MAX_SKELETON_ROWS, Math.max(1, Math.floor(agentsHeight / SIMPLE_ROW_HEIGHT)))
    : FEED_WORKING_SHOWN
  const activePlaceholder = useMemo(
    () =>
      agentsDone ? null : (
        <FeedSkeletonRows
          kind="active"
          heights={Array.from({ length: skeletonRows }, () => SIMPLE_ROW_HEIGHT)}
          revealed={revealed}
          pulse={pulse}
        />
      ),
    [agentsDone, skeletonRows, revealed, pulse]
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
  // Pull to refresh reads every connected computer's agents, workspaces, and bots again.
  const refresh = () => {
    setRefreshing(true)
    void data.refreshFeed().finally(() => setRefreshing(false))
  }
  const hasBots = botsTotal > 0 || botPlaceholders > 0
  return (
    <>
      {header}
      <FeedSearch {...props} onLongPressBot={showBotMenu}>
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
            <FeedSection hold={!botsDone} bleed>
              <MobileHomeBotStrip
                rows={faces}
                placeholders={botPlaceholders}
                placeholdersHidden={!revealed}
                askingBotIds={askingBotIds}
                onOpen={props.onOpenBot}
                onLongPress={showBotMenu}
              />
            </FeedSection>
            <FeedSection
              hold={!agentsDone}
              reserve={asksSettled ? undefined : agentsHeight}
              onHeight={asksSettled ? recordAgentsHeight : undefined}
              bleed
            >
              <MobileHomeFeedAgents
                rows={data.activeAgents}
                pending={!agentsDone}
                known={data.activeKnown}
                placeholder={activePlaceholder}
                hosts={data.sortedHosts}
                handlers={props.agentHandlers}
                first={!hasBots}
                onSeeAll={props.onSeeAllAgents}
                asks={asks}
                unfetchedAsks={unfetchedAsks}
                unfetchedBots={unfetchedBots}
                unfetchedItemsByBot={unfetchedItemsByBot}
                asksLoading={asksLoading}
                now={data.agentList.now}
                onSeeAllAsks={props.onSeeAllAsks}
                bots={data.bots.rows}
              />
            </FeedSection>
            <FeedSection bleed>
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
                onRemove={props.onRemoveHost}
                now={data.agentList.now}
                onPairDesktop={props.onPairDesktop}
              />
            </FeedSection>
            <FeedSection>
              <MobileHomeAppUpdateCard />
            </FeedSection>
          </FeedMotionContext>
        </ScrollAnimated.ScrollView>
      </FeedSearch>
      {settingsMenu.sheet}
    </>
  )
}

// A hidden tab lays out at zero; that's no shape to predict from.
const recordAgentsHeight = (height: number) =>
  height > 0 ? recordFeedPreviewLayout({ agentsHeight: Math.round(height) }) : undefined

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
function FeedSection({
  children,
  hold = false,
  bleed = false,
  reserve,
  onHeight
}: {
  children: ReactNode
  hold?: boolean
  /** Its rows draw their own lanes edge to edge, as the Simple lists do. */
  bleed?: boolean
  /** The height to keep before its content lands: what it last settled at. */
  reserve?: number
  onHeight?: (height: number) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const animate = useContext(FeedMotionContext)
  // Reduce Motion: the fade stays; nothing slides.
  const reduceMotion = useReduceMotion()
  const [held, setHeld] = useState<number | null>(null)
  return (
    <Animated.View
      style={[
        !bleed && styles.content,
        hold && held !== null && { minHeight: held },
        reserve !== undefined && { minHeight: Math.max(reserve, held ?? 0) }
      ]}
      onLayout={(event) => {
        const { height } = event.nativeEvent.layout
        if (hold && held === null) {
          setHeld(height)
        }
        onHeight?.(height)
      }}
      entering={animate ? SECTION_ENTERING : undefined}
      layout={animate && !reduceMotion ? sectionLayout : undefined}
    >
      {children}
    </Animated.View>
  )
}

// Tiles the strip holds for bots not read yet when the last launch left no count.
const BOT_TILES_GUESS = 4
const COMPUTER_ROWS_SHOWN = 2
const MAX_SKELETON_ROWS = 6
// Cap for holding an empty section's placeholder while bot asks load with no ready chats.
const ASKS_WAIT_MS = 2500
// A Simple row: 21 pt title, 19 pt line, 11 pt above and below, the gap between.
const SIMPLE_ROW_HEIGHT = 63
const COMPUTER_ROW_HEIGHT = 46

const stylesSheet = themedStyleSheet(() => ({
  content: { paddingHorizontal: spacing.lg }
}))
