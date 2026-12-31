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
import { Animated as ScrollAnimated } from 'react-native'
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
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import { FeedSkeletonRows } from './FeedSkeletonRows'
import { FEED_WORKING_SHOWN, MobileHomeFeedAgents } from '../MobileHomeFeedAgents'
import { selectPinnedBotStripRows, selectUpdatesBucket } from '../bots/home-bot-buckets'
import type { HomeBotFolder } from '../bots/home-bot-folders'
import { useHomeBotPinKeys } from '../bots/home-bot-pins'
import type { HomeBotRow } from '../bots/home-bot-row-views'
import { resolveEffectiveBotFolders, useHomeLocalFolders } from '../bots/home-local-folders'
import { buildBotFolderNameByRowKey, MobileBotSourceTag } from '../bots/MobileBotSourceTag'
import { sameNameKeys } from '../bots/MobileHomeBotRow'
import { MobileHomeBotStrip } from '../bots/MobileHomeBotStrip'
import { MobileHomeCompactBotRow } from '../bots/MobileHomeCompactBotRow'
import { useHomeBotFaces, useHomeBotPins } from '../bots/use-home-bot-pins'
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
    onSeeAllAgents: () => void
    onSeeAllBots: () => void
    onSeeAllAsks: () => void
    onOpenHost: (host: HomeComputer) => void
    onOpenHostActions: (host: HomeComputer) => void
    onRemoveHost: (host: HomeComputer) => void
    onPairDesktop: () => void
    onPastePairingCode: (code: string) => void
    onOpenSettings: () => void
    /** Show only user-pinned bots in the top strip, collapsing it when none are pinned. */
    pinnedBotsOnly?: boolean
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
  const {
    asks,
    awayAsks,
    askingBotIds,
    unfetchedAsks,
    unfetchedBots,
    unfetchedItemsByBot,
    loading
  } = data.needsYou
  const asksLoading = !botsDone || loading
  const pinnedBotsOnly = props.pinnedBotsOnly === true
  const localFoldersConfig = useHomeLocalFolders()
  const effectiveFolders = useMemo(
    () =>
      pinnedBotsOnly
        ? resolveEffectiveBotFolders({
            localConfig: localFoldersConfig,
            folderSource: data.bots.folderSource
          })
        : null,
    [pinnedBotsOnly, localFoldersConfig, data.bots.folderSource]
  )
  const activeFolders = effectiveFolders?.folders ?? EMPTY_BOT_FOLDERS
  const {
    places: pinPlaces,
    overlay: pinOverlay,
    onPin
  } = useHomeBotPins(
    pinnedBotsOnly ? data.bots.rows : EMPTY_BOT_ROWS,
    data.bots.folderSource,
    props.bottomInset + props.barHeight,
    null,
    {
      onOpenBot: props.onOpenBot,
      clientOf: (pairedHostId) =>
        data.allClients.find((entry) => entry.hostId === pairedHostId)?.client ?? null
    },
    activeFolders
  )
  const folderNameByRowKey = useMemo(
    () => buildBotFolderNameByRowKey(activeFolders),
    [activeFolders]
  )
  const unreadRows = useMemo(
    () =>
      pinnedBotsOnly
        ? selectUpdatesBucket(data.bots.rows, askingBotIds, data.agentList.now).unread
        : EMPTY_BOT_ROWS,
    [pinnedBotsOnly, data.bots.rows, askingBotIds, data.agentList.now]
  )
  const namedUnread = useMemo(
    () => sameNameKeys(pinnedBotsOnly ? data.bots.rows : EMPTY_BOT_ROWS),
    [pinnedBotsOnly, data.bots.rows]
  )
  const renderUnreadSection = useCallback(
    (first: boolean) => (
      <>
        <MobileHomeSectionHeading
          prominent
          first={first}
          title={t('home.feed.unread', 'Unread')}
          count={unreadRows.length}
        />
        {unreadRows.map((row) => {
          const place = pinPlaces.get(row.key)
          const folderName = folderNameByRowKey.get(row.key)
          return (
            <MobileHomeCompactBotRow
              key={row.key}
              row={row}
              askingBotIds={askingBotIds}
              nameComputer={namedUnread.has(row.key)}
              place={place}
              onPin={onPin}
              onOpen={props.onOpenBot}
              titleTrailing={
                place || folderName ? (
                  <MobileBotSourceTag isPinned={Boolean(place)} folderName={folderName} />
                ) : null
              }
            />
          )
        })}
      </>
    ),
    [
      unreadRows,
      pinPlaces,
      folderNameByRowKey,
      askingBotIds,
      namedUnread,
      onPin,
      props.onOpenBot,
      t
    ]
  )
  // Ready chats render immediately without waiting on bot item reads; FeedSection keeps its last
  // settled height until bot asks also settle (or the wait ends) so Computers never jumps twice.
  const hasReadyContent =
    asks.length > 0 ||
    (botsDone && unreadRows.length > 0) ||
    data.activeAgents.some((row) => rowWorks(row, data.agentList.now))
  const waitOver = useWaitOver(activeDone, ASKS_WAIT_MS)
  const asksSettled = useLatch(activeDone && (!asksLoading || waitOver))
  const agentsDone = useLatch(activeDone && (hasReadyContent || asksSettled))
  const revealed = useDelayedReveal((!agentsDone || !botsDone) && props.active)
  const preview = usePreviewLayout(revealed)
  const [peekedComputers] = useState(() => peekSettledHostList()?.catalog.length)
  const pinKeys = useHomeBotPinKeys()
  const faces = useHomeBotFaces(data.bots, askingBotIds)
  const pinnedFaces = useMemo(
    () =>
      pinnedBotsOnly
        ? selectPinnedBotStripRows(data.bots.rows, pinKeys, data.bots.folderSource.routes)
        : faces,
    [pinnedBotsOnly, data.bots.rows, pinKeys, data.bots.folderSource.routes, faces]
  )
  const stripRows = pinnedBotsOnly ? pinnedFaces : faces
  const botsTotal = stripRows.length
  useEffect(() => {
    if (botsDone) {
      recordFeedPreviewLayout({ botsTotal })
    }
  }, [botsDone, botsTotal])
  const pulse = revealed && props.active
  // Bots not read yet keep the strip's room, as many as the last launch had.
  const botPlaceholders = botsDone
    ? 0
    : pinnedBotsOnly
      ? pinKeys.length === 0
        ? 0
        : Math.max(0, Math.min(pinKeys.length, BOT_TILES_GUESS) - botsTotal)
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
  return (
    <>
      {header}
      <FeedSearch {...props}>
        <ScrollAnimated.ScrollView
          {...tabTitle.scrollProps}
          {...orderHold.scrollProps}
          contentContainerStyle={[
            // The search bar's height already counts the tab bar it stands on.
            { paddingBottom: Math.max(props.bottomInset, props.barHeight + spacing.xl) },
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
            {hasBots ? (
              <FeedSection hold={!botsDone} bleed>
                {pinnedBotsOnly && stripRows.length > 0 ? (
                  <MobileHomeSectionHeading
                    prominent
                    first
                    title={t('home.bots.pinnedLabel', 'Pinned')}
                  />
                ) : null}
                <MobileHomeBotStrip
                  active={props.active}
                  holdOrder={orderHold.holding}
                  rows={stripRows}
                  placeholders={botPlaceholders}
                  placeholdersHidden={!revealed}
                  askingBotIds={askingBotIds}
                  onOpen={props.onOpenBot}
                />
              </FeedSection>
            ) : null}
            <FeedSection
              hold={!agentsDone}
              reserve={asksSettled ? undefined : agentsHeight}
              onHeight={asksSettled ? recordAgentsHeight : undefined}
              bleed
            >
              <MobileHomeFeedAgents
                rows={data.activeAgents}
                pending={!agentsDone}
                answers={data.answers}
                placeholder={activePlaceholder}
                hosts={data.sortedHosts}
                handlers={props.agentHandlers}
                first={!hasBots}
                onSeeAll={props.onSeeAllAgents}
                asks={asks}
                awayAsks={awayAsks}
                unfetchedAsks={unfetchedAsks}
                unfetchedBots={unfetchedBots}
                unfetchedItemsByBot={unfetchedItemsByBot}
                asksLoading={asksLoading}
                now={data.agentList.now}
                onSeeAllAsks={props.onSeeAllAsks}
                bots={data.bots.rows}
                holdOrder={orderHold.holding}
                hasMiddleSection={pinnedBotsOnly && unreadRows.length > 0}
                renderMiddleSection={
                  pinnedBotsOnly && unreadRows.length > 0 ? renderUnreadSection : undefined
                }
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
      {pinnedBotsOnly ? pinOverlay : null}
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

const EMPTY_BOT_ROWS: readonly HomeBotRow[] = []
const EMPTY_BOT_FOLDERS: readonly HomeBotFolder[] = []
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
