import { Settings } from 'lucide-react-native'
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Animated as ScrollAnimated, View } from 'react-native'
import { BOTTOM_SEARCH_BAR_FADE_HEIGHT } from '../../components/nav-bar/BottomSearchBar'
import { RefreshControl } from '../../components/list/RefreshControl'
import { rowWorks } from '../../agents/agent-list-rows'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { peekSettledHostList } from '../../host-catalog/host-list-load-sharing'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { HomeComputer } from '../../account/computers/account-computers'
import { MobileHomeAppUpdateCard } from '../MobileHomeAppUpdateCard'
import { MobileHomeEmptyState } from '../MobileHomeEmptyState'
import { MobileHomeHostList } from '../MobileHomeHostList'
import { MobileHomeAppMoveBanner } from '../MobileHomeAppMoveBanner'
import { FeedSkeletonRows } from './FeedSkeletonRows'
import { FEED_WORKING_SHOWN, MobileHomeFeedAgents } from '../MobileHomeFeedAgents'
import { MobileHomeBotStrip } from '../bots/MobileHomeBotStrip'
import { useHomeBotFaces } from '../bots/use-home-bot-pins'
import {
  recordFeedPreviewLayout,
  useDelayedReveal,
  useLatch,
  usePreviewLayout,
  useWaitOver
} from '../feed-preview-layout'
import { GlidingSection } from './feed-section-motion'
import { MobileHomeTabHeader, useMobileHomeTabTitle } from './MobileHomeTabHeader'
import { useOrderHold } from './use-list-order-hold'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { FeedSearch, type FeedSearchProps } from '../search/FeedSearch'

/** Home's first tab: the bots strip, what needs you and what's working, then the computers. */
export function MobileHomeFeedTab(
  props: FeedSearchProps & {
    bottomInset: number
    suppressUpdateToast?: boolean
    onSeeAllAgents: () => void
    onSeeAllBots: () => void
    onSeeAllAsks: () => void
    onOpenHost: (host: HomeComputer) => void
    onOpenHostActions: (host: HomeComputer) => void
    onRemoveHost: (host: HomeComputer) => void
    onPairDesktop: () => void
    onPastePairingCode: (code: string) => void
    onOpenSettings: () => void
  }
) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { data } = props
  const [refreshing, setRefreshing] = useState(false)
  const [updateToastHeight, setUpdateToastHeight] = useState(0)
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
  const hasComputers = catalogIn ? data.hostCatalog.length > 0 : expectedComputers > 0
  const orderHold = useOrderHold(props.active && hasComputers, tabTitle.scrollProps.onScroll)
  if (!catalogIn && !hasComputers) {
    return header
  }
  if (!hasComputers) {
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
  const feedBottomInset =
    updateToastHeight > 0
      ? Math.max(props.bottomInset, spacing.sm + updateToastHeight - BOTTOM_SEARCH_BAR_FADE_HEIGHT)
      : props.bottomInset
  const updateToastBottom =
    Math.max(0, props.barHeight - BOTTOM_SEARCH_BAR_FADE_HEIGHT) + spacing.sm
  const updateToastOverlay =
    props.active && props.barHeight > 0 ? (
      <View
        pointerEvents="box-none"
        style={[styles.updateToastSlot, { bottom: updateToastBottom }]}
      >
        <View
          pointerEvents="box-none"
          style={[styles.updateToastColumn, isWideLayout && { maxWidth: contentMaxWidth }]}
        >
          <MobileHomeAppUpdateCard
            hidden={props.suppressUpdateToast}
            onHeightChange={setUpdateToastHeight}
          />
        </View>
      </View>
    ) : null
  return (
    <>
      {header}
      <FeedSearch {...props} overlay={updateToastOverlay}>
        <ScrollAnimated.ScrollView
          {...tabTitle.scrollProps}
          {...orderHold.scrollProps}
          contentContainerStyle={[
            { paddingBottom: feedBottomInset + props.barHeight },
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
                active={props.active}
                holdOrder={orderHold.holding}
                rows={faces}
                placeholders={botPlaceholders}
                placeholdersHidden={!revealed}
                askingBotIds={askingBotIds}
                onOpen={props.onOpenBot}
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
                holdOrder={orderHold.holding}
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
          </FeedMotionContext>
        </ScrollAnimated.ScrollView>
      </FeedSearch>
    </>
  )
}

// A hidden tab lays out at zero; that's no shape to predict from.
const recordAgentsHeight = (height: number) =>
  height > 0 ? recordFeedPreviewLayout({ agentsHeight: Math.round(height) }) : undefined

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
    <GlidingSection
      fades={animate}
      glides={animate && !reduceMotion}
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
    >
      {children}
    </GlidingSection>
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
  content: { paddingHorizontal: spacing.lg },
  updateToastSlot: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center'
  },
  updateToastColumn: {
    width: '100%',
    paddingHorizontal: spacing.lg
  }
}))
