import { Bell, CheckCheck, Ellipsis, Trash2 } from 'lucide-react-native'
import { useCallback, useMemo, useRef, useState, type ReactElement } from 'react'
import { Animated, StyleSheet, View, type HostInstance } from 'react-native'
import { RefreshControl } from '../../components/list/RefreshControl'
import { botItemPaneKey } from '#shared/bots/chats/bot-notification-pane-keys'
import {
  activityEntryNeedsYou,
  activityEntryUnread,
  buildActivityList,
  type ActivityBotRow,
  type ActivityEntry
} from '../../activity/activity-entries'
import {
  clearActivityItem,
  isActivityItemCleared,
  useActivityItemClears
} from '../../activity/activity-item-clears'
import { useActivityOrder } from '../../activity/activity-order'
import { useActivityBotItems } from '../../activity/use-activity-bot-items'
import { useActivityProjects } from '../../activity/use-activity-projects'
import { ACTIVITY_ROW_TEXT_INSET, MobileActivityRow } from '../../activity/MobileActivityRow'
import {
  ACTIVITY_UNREAD_TOGGLE_HEIGHT,
  MobileActivityUnreadToggle
} from '../../activity/MobileActivityUnreadToggle'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { AgentListRow } from '../../agents/agent-list-rows'
import type { AgentListRowHandlers } from '../../agents/MobileAgentListRows'
import { botPlaceClient, useOpenBotHome } from '../../bots/chats/use-open-bot-home'
import { TransientToast, useTransientToast } from '../../components/feedback/TransientToast'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { RowBoundary } from '../../components/feedback/RowBoundary'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { ListMoves } from '../../components/motion/ListMoves'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { hostPickerOptions } from '../../host-catalog/selection/use-connected-host-picker'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { useBottomBarSpace } from '../../components/nav-bar/above-tab-bar'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors, useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import type { MobileHomeData } from '../use-mobile-home-data'
import type { HomeBotRow } from '../bots/home-bot-rows'
import { useHomeActivityBotFilter } from './MobileHomeActivityBotFilter'
import { MobileHomeTabEmpty } from './MobileHomeTabEmpty'
import { useHomeTabComputer } from './MobileHomeTabComputer'
import { MobileHomeTabHeader, useMobileHomeTabTitle } from './MobileHomeTabHeader'
import { useOrderHold, useStillWhileHeld } from './use-list-order-hold'
import { useWhileActive } from './use-while-active'

// The picker's value for every computer at once; host ids are never empty.
const ALL_COMPUTERS = ''
// Revalidate on Activity open so a replaced same-count question updates without losing Feed/Bots caching.
const ACTIVITY_BOT_ITEMS_OPTIONS = { staleTime: 0 } as const

function useActivityBotRows(
  allRows: readonly HomeBotRow[],
  active: boolean,
  botFilter: readonly string[]
) {
  const botRows = useWhileActive(allRows, active)
  const activityBotRows = useMemo(
    () => botRows.filter((row): row is ActivityBotRow => row.kind === 'bot'),
    [botRows]
  )
  const queryBotRows = useMemo(
    () =>
      botFilter.length === 0
        ? botRows
        : botRows.filter(
            (row): row is ActivityBotRow => row.kind === 'bot' && botFilter.includes(row.key)
          ),
    [botRows, botFilter]
  )
  return { activityBotRows, queryBotRows }
}

/** Everything that waits on the user and every finished turn, across computers: one inbox. */
export function MobileHomeActivityTab(props: {
  data: MobileHomeData
  agentHandlers: AgentListRowHandlers
  /** Home is on screen and this tab is showing: only then does the list follow its reads and are
   *  bots' items read. */
  active: boolean
  filters: {
    hostId: string | null
    setHostId: (hostId: string | null) => void
    botKeys: readonly string[]
    toggleBot: (key: string) => void
    clearBots: () => void
  }
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const colorScheme = useMobileColorScheme()
  const styles = useThemedStyles(stylesSheet)
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const openBotHome = useOpenBotHome({ standalone: true })
  const { data, agentHandlers } = props
  const { hostId: pickedHost, setHostId: onPickHost, botKeys: botFilter } = props.filters
  const hosts = data.sortedHosts
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const moreRef = useRef<HostInstance>(null)
  const tabTitle = useMobileHomeTabTitle()
  const hostFilter = hosts.some((host) => host.id === pickedHost) ? pickedHost : null
  const { activityBotRows, queryBotRows } = useActivityBotRows(
    data.bots.rows,
    props.active,
    botFilter
  )

  const {
    askingBots,
    itemsByBot,
    pending,
    failed,
    refetch: refetchItems
  } = useActivityBotItems(
    queryBotRows,
    data.allClients,
    props.active,
    hostFilter,
    ACTIVITY_BOT_ITEMS_OPTIONS
  )

  const botFilterControl = useHomeActivityBotFilter({
    botRows: activityBotRows,
    hostFilter,
    selectedKeys: botFilter,
    onToggleBot: props.filters.toggleBot,
    onClearBots: props.filters.clearBots
  })

  const clears = useActivityItemClears()
  const agentList = useWhileActive(data.agentList, props.active)
  const list = useMemo(
    () =>
      buildActivityList(
        agentList,
        askingBots,
        (bot) =>
          itemsByBot.get(bot.key)?.filter((item) => !isActivityItemCleared(clears, bot, item)),
        {
          hostFilter,
          botFilter,
          botRows: activityBotRows,
          now: agentList.now
        }
      ),
    [agentList, activityBotRows, askingBots, botFilter, clears, hostFilter, itemsByBot]
  )
  const orderHold = useOrderHold(props.active, tabTitle.scrollProps.onScroll)
  const ordered = useStillWhileHeld(useActivityOrder(list.entries, props.active), orderHold.holding)
  const entries = useMemo(
    () => (unreadOnly ? ordered.filter(activityEntryUnread) : ordered),
    [ordered, unreadOnly]
  )
  const projectOf = useActivityProjects(entries, data.allClients, props.active)

  // Bulk actions reach agent rows only: asks leave when answered, not when read.
  const unreadRows = useMemo(
    () =>
      entries.flatMap((entry) =>
        entry.kind === 'agent' && !activityEntryNeedsYou(entry) && entry.row.unread === true
          ? [entry.row]
          : []
      ),
    [entries]
  )
  const readRows = useMemo(
    () =>
      entries.flatMap((entry): AgentListRow[] =>
        entry.kind === 'agent' && entry.row.clearable && entry.row.unread === false
          ? [entry.row]
          : []
      ),
    [entries]
  )
  const menuGroups: ActionSheetAction[][] = [
    [
      {
        id: 'mark-all-read',
        label: t('agents.options.markAllRead', 'Mark all read'),
        icon: CheckCheck,
        disabled: unreadRows.length === 0,
        onPress: () => agentHandlers.onSetRead(unreadRows, true)
      },
      {
        id: 'clear-read',
        label: t('activity.options.clearRead', 'Clear read'),
        icon: Trash2,
        disabled: readRows.length === 0,
        onPress: () => agentHandlers.onClear(readRows)
      }
    ]
  ]

  const openBotEntry = useCallback(
    (entry: Extract<ActivityEntry, { kind: 'item' | 'access' }>) =>
      openBotHome(
        entry.bot,
        entry.bot.bot,
        entry.kind === 'item'
          ? { paneKey: botItemPaneKey(entry.item.uid), itemOnly: true }
          : { accessRequestId: entry.request.requestId, itemOnly: true }
      ),
    [openBotHome]
  )

  const { message, showToast } = useTransientToast()
  const { allClients } = data
  const clearItem = useCallback(
    ({ bot, item }: Extract<ActivityEntry, { kind: 'item' }>) => {
      const client = allClients.find((entry) => entry.hostId === bot.pairedHostId)?.client
      void clearActivityItem(bot, item, client ? botPlaceClient(client, bot) : null).then(
        (shared) => {
          if (!shared) {
            showToast(
              t(
                'activity.options.localClear',
                'Cleared here. Sync with other devices wasn’t confirmed.'
              )
            )
          }
        }
      )
    },
    [allClients, showToast, t]
  )

  const pullToRefresh = () => {
    setRefreshing(true)
    void Promise.all([data.refreshAgents(hostFilter), refetchItems()]).finally(() =>
      setRefreshing(false)
    )
  }

  // Named only when the list really spans computers.
  const nameDesktop = useMemo(
    () =>
      new Set(
        entries.map((entry) =>
          entry.kind === 'agent'
            ? `${entry.row.hostId}/${entry.row.entry.executionHost?.id ?? LOCAL_EXECUTION_HOST_ID}`
            : `${entry.bot.pairedHostId}/${entry.bot.executionHost}`
        )
      ).size > 1,
    [entries]
  )
  const hostById = useMemo(() => new Map(hosts.map((host) => [host.id, host])), [hosts])
  const renderItem = useCallback(
    ({ item }: { item: ActivityEntry }) => (
      <RowBoundary of={[item]}>
        <MobileActivityRow
          entry={item}
          project={item.kind === 'agent' && !item.row.entry.bot ? projectOf(item.row) : null}
          host={item.kind === 'agent' ? (hostById.get(item.row.hostId) ?? null) : null}
          nameDesktop={nameDesktop}
          handlers={agentHandlers}
          onOpenBot={openBotEntry}
          onClearItem={clearItem}
        />
      </RowBoundary>
    ),
    [agentHandlers, clearItem, hostById, nameDesktop, openBotEntry, projectOf]
  )

  const filteredHosts = hosts.filter((host) => hostFilter === null || host.id === hostFilter)
  const awaitingDesktop = filteredHosts.some((host) =>
    data.hostStates[host.id] === 'connected'
      ? !data.worktreeInfo[host.id]?.catalogUnavailable
      : !data.unreachableHosts.has(host.id)
  )
  const itemStatus = failed ? (
    <MobileStateView
      title={t('activity.empty.itemsFailed', 'Couldn’t load some bot items')}
      action={{ label: t('activity.empty.retry', 'Retry'), onPress: pullToRefresh }}
    />
  ) : pending || (!data.bots.firstListed && hostFilter === null) ? (
    <MobileStateView loading title={t('activity.empty.loading', 'Loading activity…')} />
  ) : null
  const emptyState = (): ReactElement => {
    if (hosts.length === 0) {
      return (
        <ActivityEmpty
          title={t('activity.empty.caughtUp', 'You’re all caught up')}
          message={t('activity.empty.pairComputer', 'Pair a computer to see its activity here.')}
        />
      )
    }
    if (!list.anyLive) {
      return awaitingDesktop ? (
        <MobileStateView loading title={t('activity.empty.loading', 'Loading activity…')} />
      ) : (
        <ActivityEmpty
          title={t('agents.list.noComputerTitle', 'No computer connected')}
          message={t(
            'activity.empty.noComputerBody',
            'Activity shows up here once a computer connects.'
          )}
        />
      )
    }
    return unreadOnly ? (
      <ActivityEmpty title={t('activity.empty.noUnread', 'No unread activity')} />
    ) : (
      <ActivityEmpty
        title={t('activity.empty.caughtUp', 'You’re all caught up')}
        message={t(
          'activity.empty.body',
          'Agents that need you, finished turns and bot asks show up here.'
        )}
      />
    )
  }

  const barSpace = useBottomBarSpace()
  const allComputers = t('agents.filterSheet.allComputers', 'All computers')
  const filteredTitle = useHostDisplay(hosts.find((host) => host.id === hostFilter) ?? null).title
  const label = hostFilter === null ? allComputers : filteredTitle
  const computerOptions = useMemo(
    () => [{ value: ALL_COMPUTERS, label: allComputers }, ...hostPickerOptions(t, [...hosts])],
    [allComputers, hosts, t]
  )
  const { computer, picker } = useHomeTabComputer({
    label,
    state: hostFilter === null ? null : (data.hostStates[hostFilter] ?? 'disconnected'),
    pickerTitle: t('agents.filterSheet.computer', 'Computer'),
    options: computerOptions,
    selected: hostFilter ?? ALL_COMPUTERS,
    onPick: (value) => onPickHost(value === ALL_COMPUTERS ? null : value),
    chooseLabel: t('home.tabs.chooseComputer', '{{desktop}}, choose another computer', {
      desktop: label
    })
  })

  return (
    <>
      <MobileHomeTabHeader
        title={t('home.tabs.activity', 'Activity')}
        tabTitle={tabTitle}
        computer={hosts.length > 1 ? computer : null}
        filters={botFilterControl.trigger}
        trailing={
          <NavBarButton
            ref={moreRef}
            icon={Ellipsis}
            accessibilityLabel={t('agents.options.more', 'More')}
            active={menuOpen}
            onPress={() => setMenuOpen(true)}
          />
        }
      />
      <View style={styles.list}>
        <Animated.FlatList<ActivityEntry>
          {...tabTitle.scrollProps}
          {...orderHold.scrollProps}
          data={entries}
          extraData={colorScheme}
          keyExtractor={(entry) => entry.key}
          ItemSeparatorComponent={ActivitySeparator}
          renderItem={renderItem}
          ListFooterComponent={itemStatus ?? undefined}
          ListEmptyComponent={
            data.hostCatalogLoaded && !itemStatus ? (
              <View style={styles.inset}>{emptyState()}</View>
            ) : undefined
          }
          initialNumToRender={12}
          maxToRenderPerBatch={10}
          windowSize={5}
          // Avoid Android blanking clipped subviews inside a display:none tab pane on re-show.
          removeClippedSubviews={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={pullToRefresh}
              tintColor={colors.textSecondary}
              colors={[colors.textSecondary]}
            />
          }
          contentContainerStyle={[
            { paddingBottom: barSpace + ACTIVITY_UNREAD_TOGGLE_HEIGHT + spacing.lg * 2 },
            isWideLayout && { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }
          ]}
        />
        <ListMoves data={entries} />
        {list.entries.length > 0 || unreadOnly ? (
          <MobileActivityUnreadToggle on={unreadOnly} onChange={setUnreadOnly} />
        ) : null}
      </View>
      <PullDownMenu
        visible={menuOpen}
        anchorRef={moreRef}
        groups={menuGroups}
        onClose={() => setMenuOpen(false)}
      />
      <TransientToast
        message={message}
        bottomInset={barSpace + ACTIVITY_UNREAD_TOGGLE_HEIGHT + spacing.lg}
      />
      {picker}
      {botFilterControl.picker}
    </>
  )
}

function ActivitySeparator() {
  const styles = useThemedStyles(stylesSheet)
  return <View style={styles.separator} />
}

function ActivityEmpty(props: { title: string; message?: string }) {
  return <MobileHomeTabEmpty icon={Bell} {...props} />
}

const stylesSheet = themedStyleSheet((colors) => ({
  list: { flex: 1 },
  // The last row scrolls clear of the floating toggle.
  inset: { paddingHorizontal: spacing.lg },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator,
    marginLeft: ACTIVITY_ROW_TEXT_INSET,
    marginRight: spacing.lg
  }
}))
