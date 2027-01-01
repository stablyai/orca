import { Plus, Users } from 'lucide-react-native'
import { MobileBotFaceIcon } from '../../components/icons/MobileBotFaceIcon'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Animated as ScrollAnimated, View } from 'react-native'
import type { HostInstance } from 'react-native'
import { BOT_HERO_FACE } from '../../bots/avatars/MobileBotAvatar'
import { MobileBotFaceStack } from '../../bots/avatars/MobileBotFaceStack'
import { MobileBotsListEnd } from '../../bots/MobileBotsSectionHeader'
import { pairedHostIdOfBotsKey } from '../../bots/core/host-bots-read'
import { ListGroup } from '../../components/list/ListGroup'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { MobileNoMatchState, MobileStateView } from '../../components/feedback/MobileStateView'
import { MobileOfflineState } from '../../components/host-connection/MobileOfflineState'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { useBottomBarSpace } from '../../components/nav-bar/above-tab-bar'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { layout, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { ForceReconnect } from '../../transport/connection/rpc-client-context-contract'
import type { HomeBotRow, HomeBotsUnavailable } from '../bots/home-bot-rows'
import { homeBotsNotice, openInFeedMessage } from '../bots/home-bots-notice'
import { HomeBotsReadFailure } from '../bots/HomeBotsReadFailure'
import { MobileHomeBotsList } from '../bots/MobileHomeBotsList'
import { useNeedsYouFullList } from '../bots/MobileHomeNeedsYouPage'
import { useHomeNewGroup } from '../bots/use-home-new-group'
import {
  MobileSharedAgentRequestRows,
  useSharedAgentRequests
} from '../bots/MobileSharedAgentRequestRows'
import type { MobileHomeData } from '../use-mobile-home-data'
import { filterHomeBotRows, MobileHomeBotsBottomBar } from './MobileHomeBotsBottomBar'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import { useHomeBotAskLines } from '../bots/use-home-bot-ask-lines'
import { BotOpeningToast } from '../bots/BotOpeningToast'
import { useHomeBotPins } from '../bots/use-home-bot-pins'
import { MobileHomeTabEmpty } from './MobileHomeTabEmpty'
import { MobileHomeTabHeader, useMobileHomeTabTitle } from './MobileHomeTabHeader'
import { recordFeedPreviewLayout } from '../feed-preview-layout'
import { NEEDS_YOU_PREVIEW_CAP } from '../bots/needs-you-preview'
import { BotsListSkeleton } from './BotsListSkeleton'
import { useOrderHold } from './use-list-order-hold'
import { useWhileActive } from './use-while-active'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { dragDismissesKeyboard } from '../../platform/keyboard/drag-dismisses-keyboard'
import { SearchScroll } from '../../components/list/SearchScroll'

/** Every bot on every paired computer and the servers they relay, needs-you first. */
export function MobileHomeBotsTab(props: {
  data: MobileHomeData
  onCancelOpening: (() => void) | null
  bottomInset: number
  /** The tab is showing; a hidden tab keeps its list but drops its bar. */
  active: boolean
  screenFocused?: boolean
  onSubViewOpenChange?: (open: boolean) => void
  /** What the bar and keyboard cover, for Home's toasts. */
  onBarHeightChange: (height: number) => void
  onPairDesktop: () => void
  onReconnect: ForceReconnect
  onOpenFeed: () => void
  /** A connected computer takes a new bot. */
  canCreateBot: boolean
  onNewBot: () => void
  onOpenBot: (row: HomeBotRow, paneKey?: string) => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { data } = props
  const tabTitle = useMobileHomeTabTitle()
  const title = t('home.tabs.bots', 'Bots')
  const [query, setQuery] = useState('')
  const [barHeight, setBarHeight] = useState(0)
  const barSpace = useBottomBarSpace()
  const [menuOpen, setMenuOpen] = useState(false)
  const newRef = useRef<HostInstance>(null)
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
  const { bots, asks, askingBotIds: asking, unfetchedItemsByBot, now } = data.botsList
  // + keeps its place while the last list stands in; its sheet reads the live computers.
  const canCreate = useWhileActive(props.canCreateBot, bots === data.bots)
  const notice = useBotsTabNotice(data, query, listed, canCreate)
  const orderHold = useOrderHold(
    props.active &&
      data.hostCatalogLoaded &&
      data.hostCatalogAuthoritative &&
      notice.kind === 'lines',
    tabTitle.scrollProps.onScroll
  )
  const newActions: ActionSheetAction[] = [
    ...(canCreate
      ? [
          {
            id: 'new-bot',
            label: t('bots.section.newBot', 'New bot'),
            icon: MobileBotFaceIcon,
            closeBeforePress: true,
            onPress: props.onNewBot
          }
        ]
      : []),
    ...(newGroup.available
      ? [
          {
            id: 'new-group',
            label: t('bots.groups.newGroup', 'New group'),
            icon: Users,
            closeBeforePress: true,
            onPress: newGroup.start
          }
        ]
      : [])
  ]
  // Home has no manual order, so Reorder… stays on the computer's page.
  const header = (
    <MobileHomeTabHeader
      title={title}
      tabTitle={tabTitle}
      create={
        newActions.length > 0 && notice.kind !== 'first' ? (
          <NavBarButton
            ref={newRef}
            icon={Plus}
            accessibilityLabel={
              newActions.length === 1 ? newActions[0].label : t('home.bots.new', 'New bot or group')
            }
            active={menuOpen}
            // With one choice, + opens it straight away instead of a one-row menu.
            onPress={newActions.length === 1 ? newActions[0].onPress : () => setMenuOpen(true)}
          />
        ) : undefined
      }
    />
  )
  const chrome = (
    <>
      <PullDownMenu
        visible={menuOpen}
        anchorRef={newRef}
        groups={[newActions]}
        onClose={() => setMenuOpen(false)}
      />
      {newGroup.sheets}
    </>
  )
  const { rows } = bots
  const listedRows = useWhileActive(rows, props.active)
  const folderSource = useWhileActive(bots.folderSource, props.active)
  const activeAsks = useWhileActive(asks, props.active)
  const activeUnfetchedItemsByBot = useWhileActive(unfetchedItemsByBot, props.active)
  const askingBotIds = useWhileActive(asking, props.active)
  const activeNow = useWhileActive(now, props.active)
  const { folders, overlay, ...pins } = useHomeBotPins(
    listedRows,
    folderSource,
    barHeight,
    props.onCancelOpening,
    { onOpenBot: props.onOpenBot, clientOf }
  )
  const shown = useMemo(
    () => filterHomeBotRows(listedRows, query, folders),
    [listedRows, query, folders]
  )
  const { onOpenBot } = props
  const { askLines, askCount } = useHomeBotAskLines({
    asks: activeAsks,
    rows: listedRows,
    unfetchedItemsByBot: activeUnfetchedItemsByBot,
    now: activeNow,
    onOpenBot
  })
  const waitingForBots = notice.kind === 'waiting'
  const searchable = props.active && data.hostCatalogLoaded && (rows.length > 0 || waitingForBots)
  const allowed =
    props.active &&
    data.hostCatalogLoaded &&
    data.hostCatalogAuthoritative &&
    notice.kind === 'lines'
  const needsYou = useNeedsYouFullList(props, {
    allowed,
    listedRows,
    folders,
    asks: askLines,
    askCount,
    askingBotIds,
    pins,
    barHeight,
    onBarHeight
  })
  // Without its bar (no bots, or another tab), the tab covers nothing above the tab bar.
  useEffect(() => {
    if (!searchable && !needsYou.isOpen) {
      onBarHeight(0)
    }
  }, [searchable, needsYou.isOpen, onBarHeight])
  // So the next launch's skeleton has the shape of this list.
  useEffect(() => {
    if (data.botsListReady && !waitingForBots) {
      const unpinned = [...askLines.keys()].filter((key) => !pins.places.has(key))
      recordFeedPreviewLayout({ botsAsking: Math.min(unpinned.length, NEEDS_YOU_PREVIEW_CAP + 1) })
    }
  }, [data.botsListReady, waitingForBots, askLines, pins.places])
  const waiting = props.onCancelOpening && (
    <BotOpeningToast onCancel={props.onCancelOpening} bottomInset={barSpace} />
  )
  if (
    notice.kind !== 'waiting' &&
    (!data.hostCatalogAuthoritative ||
      (notice.kind === 'unavailable' && data.hostCatalog.length > 0))
  ) {
    return (
      <>
        {header}
        <MobileStateView
          icon={MobileBotFaceIcon}
          title={t('home.bots.unavailable', 'Bots unavailable')}
          message={t('home.bots.checkComputers', 'Check your computer connections in Feed.')}
          action={{ label: t('home.bots.openFeed', 'Open Feed'), onPress: props.onOpenFeed }}
          bottomInset={props.bottomInset}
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
          <HomeBotsReadFailure failures={notice.failures} bottomInset={props.bottomInset} />
        </ScrollAnimated.ScrollView>
        {chrome}
        {waiting}
      </>
    )
  }
  if (notice.kind === 'unavailable' || notice.kind === 'first') {
    const pair = data.hostCatalog.length === 0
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
            title={
              pair
                ? t('home.bots.pairTitle', 'Bots on your phone')
                : t('home.bots.noBotsTitle', 'No bots yet')
            }
            message={
              pair
                ? t('home.bots.pairComputer', 'Pair a computer to see its bots here.')
                : t(
                    'home.bots.firstBody',
                    'Start with a template or describe what you want your bot to do.'
                  )
            }
            action={
              pair
                ? {
                    label: t('home.computers.pairComputer', 'Pair a computer'),
                    onPress: props.onPairDesktop
                  }
                : canCreate
                  ? { label: t('bots.section.newBot', 'New bot'), onPress: props.onNewBot }
                  : null
            }
            bottomInset={props.bottomInset}
          />
        </ScrollAnimated.ScrollView>
        {waiting}
      </>
    )
  }
  if (notice.kind === 'offline') {
    const { entry } = notice
    const host = pairedHostIdOfBotsKey(entry.key) ?? entry.key
    const openFromFeed = data.botsList.onDemandHosts.get(host)
    const reconnect =
      entry.desktopLabel === undefined && data.sortedHosts.some((item) => item.id === host)
        ? props.onReconnect
        : null
    return (
      <>
        {header}
        <MobileOfflineState
          hostName={entry.label}
          title={reconnect ? openFromFeed : undefined}
          message={
            openFromFeed === undefined
              ? undefined
              : reconnect
                ? t('components.hostCard.tapToConnect', 'Tap to connect')
                : openInFeedMessage(t, openFromFeed)
          }
          onReconnect={reconnect ? () => void reconnect(host) : null}
          bottomInset={props.bottomInset}
        />
        {waiting}
      </>
    )
  }
  const narrowed = listedRows.length > 0 && query.trim() !== ''
  const listStyle = [
    { paddingBottom: searchable ? barHeight + spacing.sm : props.bottomInset },
    isWideLayout && {
      maxWidth: contentMaxWidth,
      width: '100%' as const,
      alignSelf: 'center' as const
    }
  ]
  const main = (
    <>
      {header}
      {notice.kind === 'waiting' ? (
        <BotsListSkeleton />
      ) : notice.kind === 'empty' ? (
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
          bottomInset={props.bottomInset}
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
          keyboardShouldPersistTaps="handled"
          {...dragDismissesKeyboard()}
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
              <MobileNoMatchState onClear={() => setQuery('')} />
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
            askCount={askCount}
            askingBotIds={askingBotIds}
            underInvites={requests.length > 0}
            holdOrder={orderHold.holding}
            onOpen={onOpenBot}
            {...needsYou.listProps}
          />
          {!narrowed && notice.lines.length > 0 ? (
            <MobileBotsListEnd lines={notice.lines} underRows={listedRows.length > 0} />
          ) : null}
          <View style={styles.content}>
            {!narrowed && notice.updates.length > 0 ? (
              <HomeBotsUpdateRows entries={notice.updates} />
            ) : null}
          </View>
        </ScrollAnimated.ScrollView>
      )}
      <SearchScroll query={query} list={tabTitle.list} />
      {searchable && !needsYou.isOpen ? (
        <MobileHomeBotsBottomBar
          query={query}
          onQueryChange={setQuery}
          onCoveredHeightChange={onBarHeight}
        />
      ) : null}
    </>
  )
  return (
    <>
      {needsYou.wrap(main)}
      {chrome}
      {overlay}
    </>
  )
}

/** What the tab says beside its rows, once the list is ready. */
function useBotsTabNotice(
  data: MobileHomeData,
  query: string,
  requests: boolean,
  canCreate: boolean
) {
  const t = useMobileTranslation()
  const { bots, onDemandHosts } = data.botsList
  // A search over kept names needn't wait for the computers.
  const loading =
    !data.hostCatalogLoaded ||
    (!data.botsListReady && (bots.rows.length === 0 || query.trim() === ''))
  return useMemo(
    () =>
      loading
        ? { kind: 'waiting' as const }
        : homeBotsNotice(bots, t, requests, canCreate, onDemandHosts),
    [loading, bots, t, requests, canCreate, onDemandHosts]
  )
}

/** The paired computer, with its Update; a server is named and its computer updates it. */
function homeBotsUpdateTarget(entry: HomeBotsUnavailable) {
  const hostId = pairedHostIdOfBotsKey(entry.key)
  return entry.desktopLabel === undefined && hostId
    ? { hostId, hostName: entry.label }
    : { serverName: entry.label }
}

function HomeBotsUpdateRows(props: { entries: readonly HomeBotsUnavailable[] }) {
  const t = useMobileTranslation()
  return (
    <ListGroup>
      {props.entries.map((entry) => (
        <HostUpdateNotice
          key={entry.key}
          variant="row"
          feature={t('home.bots.needsNewerOrca', 'Bots need a newer version.')}
          {...homeBotsUpdateTarget(entry)}
        />
      ))}
    </ListGroup>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  // Notices keep the page's inset; the bots' rows run edge to edge, as Sessions'.
  content: { paddingHorizontal: layout.screenInset },
  empty: { flexGrow: 1 }
}))
