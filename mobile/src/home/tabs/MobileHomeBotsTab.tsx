import type { AgentListRowHandlers } from '../../agents/MobileAgentListRows'
import { MobileBotFaceIcon } from '../../components/icons/MobileBotFaceIcon'
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import { Animated as ScrollAnimated, View } from 'react-native'
import { BOT_HERO_FACE } from '../../bots/avatars/MobileBotAvatar'
import { MobileBotFaceStack } from '../../bots/avatars/MobileBotFaceStack'
import { MobileBotsListEnd } from '../../bots/MobileBotsSectionHeader'
import { pairedHostIdOfBotsKey } from '../../bots/core/host-bots-read'
import { RefreshControl } from '../../components/list/RefreshControl'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import {
  MobileNoMatchState,
  MobileOfflineState,
  MobileStateView
} from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { layout, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { ForceReconnect } from '../../transport/connection/rpc-client-context-contract'
import type { HomeBotRow } from '../bots/home-bot-rows'
import { HomeBotsUpdateRows, homeBotsUpdateTarget } from '../bots/HomeBotsUpdateRows'
import { homeBotsNotice } from '../bots/home-bots-notice'
import { HomeBotsReadFailure } from '../bots/HomeBotsReadFailure'
import { MobileHomeBotsList } from '../bots/MobileHomeBotsList'
import { useHomeNewGroup } from '../bots/use-home-new-group'
import {
  MobileSharedAgentRequestRows,
  useSharedAgentRequests
} from '../bots/MobileSharedAgentRequestRows'
import type { MobileHomeData } from '../use-mobile-home-data'
import { MobileHomeAppMoveBanner } from '../MobileHomeAppMoveBanner'
import { MobileHomeAppUpdateCard } from '../MobileHomeAppUpdateCard'
import { MobileHomeEmptyState } from '../MobileHomeEmptyState'
import { HomeNewBotButton } from '../bots/HomeNewBotButton'
import { MobileSegmentedControl } from '../../components/controls/MobileSegmentedControl'
import { MobileHomeActivityTab } from './MobileHomeActivityTab'
import {
  filterHomeBotRows,
  homeBotPlaceChoices,
  homeBotsFilterCount,
  NO_HOME_BOTS_FILTER
} from '../bots/home-bots-filter'
import { HomeBotsFilterMenu } from '../bots/HomeBotsFilterMenu'
import { HomeListBottomBar } from './HomeListBottomBar'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import { useHomeBotAskLines } from '../bots/use-home-bot-ask-lines'
import { BotOpeningToast } from '../bots/BotOpeningToast'
import { useHomeBotPins } from '../bots/use-home-bot-pins'
import { MobileHomeTabEmpty } from './MobileHomeTabEmpty'
import {
  HomeSettingsButton,
  MobileHomeTabHeader,
  useMobileHomeTabTitle,
  type MobileHomeTabTitleState
} from './MobileHomeTabHeader'
import { HomeBotSkeletonRows } from '../bots/HomeBotSkeletonRows'
import { useDelayedReveal } from './use-delayed-reveal'
import { useOrderHold } from './use-list-order-hold'
import { useWhileActive } from './use-while-active'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

const LOADING_ROWS = Array.from({ length: 7 }, () => 62)

/** Every bot on every paired computer and the servers they relay, in desktop's order, and what they've been up to. */
export function MobileHomeBotsTab(props: {
  data: MobileHomeData
  onCancelOpening: () => void
  showOpening: boolean
  bottomInset: number
  /** The tab is showing; a hidden tab keeps its list but drops its bar. */
  active: boolean
  screenFocused?: boolean
  /** What the bar and keyboard cover, for Home's toasts. */
  onBarHeightChange: (height: number) => void
  /** For the bots' Activity: what a press, a hold or a swipe on a chat does. */
  agentHandlers: AgentListRowHandlers
  onPairDesktop: () => void
  onPastePairingCode: (code: string) => void
  onReconnect: ForceReconnect
  onOpenHosts: () => void
  /** Absent when no connected computer takes a new bot. */
  onNewBot?: () => void
  /** Absent while no computer is connected to start one on. */
  onNewChat?: () => void
  onOpenBot: (row: HomeBotRow, paneKey?: string) => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { data } = props
  const tabTitle = useMobileHomeTabTitle()
  const [segment, setSegment] = useState<'bots' | 'activity'>('bots')
  const [query, setQuery] = useState('')
  const [barHeight, setBarHeight] = useState(0)
  const [pickedFilter, setFilter] = useState(NO_HOME_BOTS_FILTER)
  const [refreshing, setRefreshing] = useState(false)
  const { onBarHeightChange } = props
  const onBarHeight = useCallback(
    (height: number) => {
      setBarHeight(height)
      onBarHeightChange(height)
    },
    [onBarHeightChange]
  )
  const { allClients } = data
  const clientOf = useCallback(
    (hostId: string) => allClients.find((entry) => entry.hostId === hostId)?.client ?? null,
    [allClients]
  )
  const newGroup = useHomeNewGroup({
    hosts: data.sortedHosts,
    bots: data.bots,
    hostStates: data.hostStates,
    clientOf,
    router: data.router,
    active: props.active
  })
  const hostIds = useMemo(() => data.hostCatalog.map((host) => host.id), [data.hostCatalog])
  const requests = useSharedAgentRequests(hostIds)
  const listed = requests.length > 0
  const { bots, asks, askingBotIds: asking, unfetchedItemsByBot } = data.botsList
  const canCreate = props.onNewBot !== undefined
  const notice = useMemo(
    () => homeBotsNotice(bots, t, listed, canCreate),
    [bots, t, listed, canCreate]
  )
  const orderHold = useOrderHold(
    props.active &&
      data.hostCatalogLoaded &&
      data.hostCatalogAuthoritative &&
      notice.kind === 'lines',
    tabTitle.scrollProps.onScroll
  )
  const { rows } = bots
  const listedRows = useWhileActive(rows, props.active)
  const folderSource = useWhileActive(bots.folderSource, props.active)
  const activeAsks = useWhileActive(asks, props.active)
  const activeUnfetchedItemsByBot = useWhileActive(unfetchedItemsByBot, props.active)
  const askingBotIds = useWhileActive(asking, props.active)
  const { folders, overlay, ...pins } = useHomeBotPins(
    listedRows,
    folderSource,
    barHeight,
    props.showOpening ? props.onCancelOpening : null
  )
  const places = useMemo(() => homeBotPlaceChoices(listedRows), [listedRows])
  // A computer that left the list falls back to every computer.
  const filter = useMemo(
    () =>
      pickedFilter.place === null || places.some(({ key }) => key === pickedFilter.place)
        ? pickedFilter
        : { ...pickedFilter, place: null },
    [pickedFilter, places]
  )
  // Until the paired computers are read there may be some, so the page's frame is there from the start.
  const unpaired = data.hostCatalogAuthoritative && data.hostCatalog.length === 0
  const segments = [
    { value: 'bots' as const, label: t('home.bots.allBots', 'All bots') },
    { value: 'activity' as const, label: t('home.tabs.activity', 'Activity') }
  ]
  const headerWith = (scroll: MobileHomeTabTitleState, action: ReactElement | null) => (
    <>
      <MobileHomeTabHeader
        title={t('home.tabs.bots', 'Bots')}
        tabTitle={scroll}
        trailing={
          <>
            {action}
            {!unpaired ? (
              <HomeBotsFilterMenu filter={filter} onFilterChange={setFilter} places={places} />
            ) : null}
            <HomeSettingsButton />
          </>
        }
        accessory={
          !unpaired ? (
            <MobileSegmentedControl
              segments={segments}
              selected={segment}
              onSelect={(next) => {
                if (next !== segment) {
                  props.onCancelOpening()
                  setSegment(next)
                }
              }}
              fill
              tabs
              testIDPrefix="bots-segment-"
            />
          ) : null
        }
      />
      <View style={styles.content}>
        <MobileHomeAppMoveBanner />
      </View>
    </>
  )
  // Home has no manual order, so Reorder… stays on the computer's page.
  const header = headerWith(
    tabTitle,
    <HomeNewBotButton
      onNewBot={props.onNewBot}
      onNewGroup={newGroup.available ? newGroup.start : undefined}
    />
  )
  const shown = useMemo(
    () => filterHomeBotRows(listedRows, query, folders, filter, askingBotIds),
    [listedRows, query, folders, filter, askingBotIds]
  )
  const { onOpenBot } = props
  const askLines = useHomeBotAskLines({
    asks: activeAsks,
    unfetchedItemsByBot: activeUnfetchedItemsByBot,
    onOpenBot
  })
  // As on Threads and Workspaces, there from the start and whatever the list holds.
  const mainBarShown = props.active && !unpaired
  const bottomInset = mainBarShown ? barHeight : props.bottomInset
  // Without its bar (nothing paired, or another tab), the tab covers nothing above the tab bar.
  useEffect(() => {
    if (!mainBarShown) {
      onBarHeight(0)
    }
  }, [mainBarShown, onBarHeight])
  const loading =
    !data.hostCatalogLoaded ||
    notice.kind === 'waiting' ||
    (!data.botsListReady && !listed && (rows.length === 0 || !query.trim()))
  const loadingRevealed = useDelayedReveal(loading && props.active)
  const foot = (
    <>
      {mainBarShown ? (
        <HomeListBottomBar
          query={query}
          onQueryChange={setQuery}
          placeholder={
            segment === 'bots'
              ? t('home.bots.search', 'Search bots')
              : t('home.bots.searchActivity', 'Search activity')
          }
          onCoveredHeightChange={onBarHeight}
          onNewChat={props.onNewChat}
        />
      ) : null}
      {newGroup.sheets}
    </>
  )
  const waiting = (
    <>
      {foot}
      {props.showOpening && (
        <BotOpeningToast onCancel={props.onCancelOpening} bottomInset={bottomInset} />
      )}
    </>
  )
  if (unpaired) {
    return (
      <>
        {header}
        <MobileHomeEmptyState
          contentMaxWidth={contentMaxWidth}
          isWideLayout={isWideLayout}
          onScanCode={props.onPairDesktop}
          onPasteCode={props.onPastePairingCode}
        />
      </>
    )
  }
  const clearNarrowing = () => {
    setQuery('')
    setFilter(NO_HOME_BOTS_FILTER)
  }
  if (segment === 'activity' && data.hostCatalogAuthoritative) {
    return (
      <>
        <MobileHomeActivityTab
          data={data}
          agentHandlers={props.agentHandlers}
          active={props.active && props.screenFocused !== false}
          bots={{ header: headerWith, query, filter, onClear: clearNarrowing, bottomInset }}
        />
        {waiting}
      </>
    )
  }
  if (loading) {
    return (
      <>
        {header}
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={t('home.bots.loading', 'Loading bots…')}
        >
          <HomeBotSkeletonRows heights={LOADING_ROWS} revealed={loadingRevealed} />
        </View>
        {waiting}
      </>
    )
  }
  if (!data.hostCatalogAuthoritative || notice.kind === 'unavailable') {
    return (
      <>
        {header}
        <MobileStateView
          icon={MobileBotFaceIcon}
          title={t('home.bots.unavailable', 'Bots unavailable')}
          message={t('home.bots.checkHosts', 'Check your computer connections in Settings.')}
          action={{ label: t('home.bots.openHosts', 'Open Hosts'), onPress: props.onOpenHosts }}
          bottomInset={bottomInset}
        />
        {waiting}
      </>
    )
  }
  if (notice.kind === 'failed') {
    return (
      <>
        {header}
        <ScrollAnimated.ScrollView {...tabTitle.scrollProps} contentContainerStyle={styles.empty}>
          <HomeBotsReadFailure failures={notice.failures} bottomInset={bottomInset} />
        </ScrollAnimated.ScrollView>
        {waiting}
      </>
    )
  }
  if (notice.kind === 'first') {
    return (
      <>
        {header}
        <ScrollAnimated.ScrollView {...tabTitle.scrollProps} contentContainerStyle={styles.empty}>
          <MobileStateView
            iconElement={
              <MobileBotFaceStack
                faces={[
                  { id: 'A1', avatar: { kind: 'mascot', id: 'A1' } },
                  { id: 'G1', avatar: { kind: 'mascot', id: 'G1' } },
                  { id: 'D1', avatar: { kind: 'mascot', id: 'D1' } }
                ]}
                slot={BOT_HERO_FACE}
                ringColor={colors.groupedPage}
              />
            }
            title={t('home.bots.noBotsTitle', 'No bots yet')}
            message={t(
              'home.bots.firstBody',
              'Start with a template or describe what you want your bot to do.'
            )}
            action={
              props.onNewBot
                ? { label: t('bots.section.newBot', 'New bot'), onPress: props.onNewBot }
                : null
            }
            bottomInset={bottomInset}
          />
        </ScrollAnimated.ScrollView>
        {waiting}
      </>
    )
  }
  if (notice.kind === 'offline') {
    const { entry } = notice
    const host = pairedHostIdOfBotsKey(entry.key) ?? entry.key
    const reconnect =
      entry.desktopLabel === undefined && data.sortedHosts.some((item) => item.id === host)
        ? props.onReconnect
        : null
    return (
      <>
        {header}
        <MobileOfflineState
          hostName={entry.label}
          onReconnect={reconnect ? () => void reconnect(host) : null}
          bottomInset={bottomInset}
        />
        {waiting}
      </>
    )
  }
  const searching = query.trim() !== ''
  const narrowed = listedRows.length > 0 && (searching || homeBotsFilterCount(filter) > 0)
  const listStyle = [
    { paddingBottom: bottomInset + spacing.sm },
    isWideLayout && {
      maxWidth: contentMaxWidth,
      width: '100%' as const,
      alignSelf: 'center' as const
    }
  ]
  const main = (
    <>
      {header}
      {notice.kind === 'empty' ? (
        <ScrollAnimated.ScrollView
          key="bots-off"
          {...tabTitle.scrollProps}
          contentContainerStyle={listStyle}
        >
          <MobileHomeTabEmpty
            icon={MobileBotFaceIcon}
            title={notice.title}
            message={notice.message}
          />
        </ScrollAnimated.ScrollView>
      ) : notice.kind === 'update' && notice.entries.length === 1 && notice.entries[0] ? (
        <HostUpdateNotice
          variant="screen"
          feature={t('home.bots.needsNewerOrca', 'Bots need a newer version.')}
          {...homeBotsUpdateTarget(notice.entries[0])}
          bottomInset={bottomInset}
        />
      ) : notice.kind === 'update' ? (
        <ScrollAnimated.ScrollView {...tabTitle.scrollProps} contentContainerStyle={listStyle}>
          <View style={styles.content}>
            <HomeBotsUpdateRows entries={notice.entries} />
          </View>
        </ScrollAnimated.ScrollView>
      ) : (
        <ScrollAnimated.ScrollView
          {...tabTitle.scrollProps}
          {...orderHold.scrollProps}
          contentContainerStyle={listStyle}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true)
                void data.refreshBots().finally(() => setRefreshing(false))
              }}
              tintColor={colors.textSecondary}
              colors={[colors.textSecondary]}
            />
          }
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          {requests.length > 0 && !narrowed ? (
            <>
              <MobileHomeSectionHeading prominent title={t('home.bots.invites', 'Invites')} first />
              <MobileSharedAgentRequestRows requests={requests} />
            </>
          ) : null}
          <View style={styles.content}>
            {!narrowed && notice.failures.length > 0 ? (
              <HomeBotsReadFailure failures={notice.failures} inline />
            ) : null}
            {shown.length === 0 && narrowed ? (
              <MobileNoMatchState
                onClear={clearNarrowing}
                clearLabel={
                  searching ? undefined : t('homeWorkspaces.clearFilters', 'Clear filters')
                }
              />
            ) : null}
          </View>
          <MobileHomeBotsList
            rows={shown}
            listedRows={listedRows}
            folders={folders}
            {...pins}
            query={query}
            narrowed={narrowed}
            asks={askLines}
            askingBotIds={askingBotIds}
            holdOrder={orderHold.holding}
            onOpen={onOpenBot}
          />
          <View style={styles.content}>
            {narrowed ? null : (
              <>
                {notice.lines.length > 0 ? (
                  <MobileBotsListEnd lines={notice.lines} underRows={listedRows.length > 0} />
                ) : null}
                {notice.updates.length > 0 ? <HomeBotsUpdateRows entries={notice.updates} /> : null}
                <MobileHomeAppUpdateCard />
              </>
            )}
          </View>
        </ScrollAnimated.ScrollView>
      )}
      {foot}
    </>
  )
  return (
    <>
      {main}
      {overlay}
    </>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  // Notices keep the page's inset; the bots' rows run edge to edge, as Sessions'.
  content: { paddingHorizontal: layout.screenInset },
  empty: { flexGrow: 1 }
}))
