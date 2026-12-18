import { Bell, CheckCheck, Ellipsis, Trash2 } from 'lucide-react-native'
import { useCallback, useMemo, useRef, useState, type ReactElement } from 'react'
import { Animated, Platform, RefreshControl, Text, View, type HostInstance } from 'react-native'
import { botItemPaneKey } from '../../../../src/shared/bots/bot-notification-pane-keys'
import { buildActivityList, type ActivityEntry } from '../../activity/activity-entries'
import { useActivityBotItems } from '../../activity/use-activity-bot-items'
import { MobileActivityBotRow } from '../../activity/MobileActivityBotRow'
import type { AgentListRow } from '../../agents/agent-list-rows'
import { MobileAgentListRow, type AgentListRowHandlers } from '../../agents/MobileAgentListRows'
import {
  AgentRowVisibilityContext,
  useAgentListViewability
} from '../../agents/presentation/agent-spinner-visibility'
import { useOpenBotHome } from '../../bots/use-open-bot-home'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { MobileSegmentedControl } from '../../components/controls/MobileSegmentedControl'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { hostPickerOptions } from '../../host-catalog/selection/use-connected-host-picker'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors, useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { homeListStylesSheet } from '../home-list-styles'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import type { MobileHomeData } from '../use-mobile-home-data'
import { MobileHomeTabEmpty } from './MobileHomeTabEmpty'
import { useHomeTabComputer } from './MobileHomeTabComputer'
import { MobileHomeTabHeader, useMobileHomeTabTitle } from './MobileHomeTabHeader'
import { useWhileActive } from './use-while-active'

type Cell =
  | {
      kind: 'heading'
      key: string
      section: 'needs-you' | 'updates'
      count: number
      first: boolean
    }
  | { kind: 'entry'; key: string; entry: ActivityEntry; first: boolean; last: boolean }

type ActivityFilter = 'all' | 'unread'

// The picker's value for every computer at once; host ids are never empty.
const ALL_COMPUTERS = ''

/** Everything that waits on the user and every finished turn, across computers: one inbox. */
export function MobileHomeActivityTab(props: {
  data: MobileHomeData
  agentHandlers: AgentListRowHandlers
  /** Home is on screen and this tab is showing: only then does the list follow its reads and are
   *  bots' items read. */
  active: boolean
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const colorScheme = useMobileColorScheme()
  const styles = useThemedStyles(stylesSheet)
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const openBotHome = useOpenBotHome({ standalone: true })
  const viewability = useAgentListViewability(Platform.OS !== 'web')
  const { data, agentHandlers } = props
  const hosts = data.sortedHosts
  const [pickedHost, setPickedHost] = useState<string | null>(null)
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const moreRef = useRef<HostInstance>(null)
  const tabTitle = useMobileHomeTabTitle()
  const hostFilter = hosts.some((host) => host.id === pickedHost) ? pickedHost : null

  const {
    askingBots,
    itemsByBot,
    pending,
    failed,
    refetch: refetchItems
  } = useActivityBotItems(
    useWhileActive(data.bots.rows, props.active),
    data.allClients,
    props.active,
    hostFilter
  )

  const agentList = useWhileActive(data.agentList, props.active)
  const list = useMemo(
    () =>
      buildActivityList(agentList, askingBots, (bot) => itemsByBot.get(bot.key), {
        hostFilter,
        unreadOnly,
        now: agentList.now
      }),
    [agentList, askingBots, itemsByBot, hostFilter, unreadOnly]
  )
  const cells = useMemo(() => activityCells(list.needsYou, list.updates), [list])

  // Bulk actions reach agent rows only: asks leave when answered, not when read.
  const unreadRows = useMemo(
    () =>
      list.updates.flatMap((entry) =>
        entry.kind === 'agent' && entry.row.unread === true ? [entry.row] : []
      ),
    [list.updates]
  )
  const { onClear } = agentHandlers
  // Stable while the read rows are, so the list's rows don't all redraw on every Home update.
  const clearRead = useMemo(() => {
    const rows = list.updates.flatMap((entry): AgentListRow[] =>
      entry.kind === 'agent' && entry.row.clearable && entry.row.unread === false ? [entry.row] : []
    )
    return rows.length > 0 ? () => onClear(rows) : undefined
  }, [list.updates, onClear])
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
        disabled: !clearRead,
        onPress: () => clearRead?.()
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

  const pullToRefresh = () => {
    setRefreshing(true)
    void Promise.all([data.refreshAgents(), refetchItems()]).finally(() => setRefreshing(false))
  }

  const nameDesktop = hosts.length > 1 && hostFilter === null
  const hostById = useMemo(() => new Map(hosts.map((host) => [host.id, host])), [hosts])
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const renderItem = useCallback(
    ({ item }: { item: Cell }) => {
      if (item.kind === 'heading') {
        return (
          <View style={styles.inset}>
            <MobileHomeSectionHeading
              title={
                item.section === 'needs-you'
                  ? t('agents.sections.needsYou', 'Needs you')
                  : t('activity.sections.updates', 'Updates')
              }
              first={item.first}
              {...(item.section === 'needs-you'
                ? {
                    badge: {
                      count: item.count,
                      label:
                        item.count === 1
                          ? t('agents.sections.needYouCount_one', '{{count}} needs you', {
                              count: 1
                            })
                          : t('agents.sections.needYouCount_other', '{{count}} need you', {
                              count: item.count
                            })
                    }
                  }
                : clearRead
                  ? {
                      aside: t('activity.options.clearRead', 'Clear read'),
                      onAsidePress: clearRead
                    }
                  : {})}
            />
          </View>
        )
      }
      const { entry } = item
      return (
        <View style={[styles.cell, item.first && styles.cellFirst, item.last && styles.cellLast]}>
          {item.first ? null : <View style={homeListStyles.separator} />}
          {entry.kind === 'agent' ? (
            <MobileAgentListRow
              row={entry.row}
              host={hostById.get(entry.row.hostId) ?? null}
              footer="workspace"
              nameDesktop={nameDesktop}
              onToggleWorkers={noop}
              handlers={agentHandlers}
              visibilityKey={item.key}
            />
          ) : (
            <MobileActivityBotRow entry={entry} nameDesktop={nameDesktop} onOpen={openBotEntry} />
          )}
        </View>
      )
    },
    [agentHandlers, clearRead, homeListStyles, hostById, nameDesktop, openBotEntry, styles, t]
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
    onPick: (value) => setPickedHost(value === ALL_COMPUTERS ? null : value),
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
      <View style={styles.filter}>
        <MobileSegmentedControl<ActivityFilter>
          segments={[
            { value: 'all', label: t('activity.filter.all', 'All') },
            {
              value: 'unread',
              label: t('activity.filter.unread', 'Unread'),
              trailing:
                list.unreadCount > 0 && !unreadOnly ? (
                  <Text style={styles.count}>{` ${list.unreadCount}`}</Text>
                ) : undefined
            }
          ]}
          selected={unreadOnly ? 'unread' : 'all'}
          onSelect={(value) => setUnreadOnly(value === 'unread')}
        />
      </View>
      <AgentRowVisibilityContext value={viewability.store}>
        <Animated.FlatList<Cell>
          {...tabTitle.scrollProps}
          {...viewability.listProps}
          data={cells}
          extraData={colorScheme}
          keyExtractor={(cell) => cell.key}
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
            { paddingBottom: spacing.xl },
            isWideLayout && { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }
          ]}
        />
      </AgentRowVisibilityContext>
      <PullDownMenu
        visible={menuOpen}
        anchorRef={moreRef}
        groups={menuGroups}
        onClose={() => setMenuOpen(false)}
      />
      {picker}
    </>
  )
}

const noop = () => {}

function activityCells(
  needsYou: readonly ActivityEntry[],
  updates: readonly ActivityEntry[]
): Cell[] {
  const cells: Cell[] = []
  const section = (id: 'needs-you' | 'updates', entries: readonly ActivityEntry[]) => {
    if (entries.length === 0) {
      return
    }
    cells.push({
      kind: 'heading',
      key: `heading:${id}`,
      section: id,
      count: entries.length,
      first: cells.length === 0
    })
    entries.forEach((entry, at) =>
      cells.push({
        kind: 'entry',
        key: `${id}:${entry.key}`,
        entry,
        first: at === 0,
        last: at === entries.length - 1
      })
    )
  }
  section('needs-you', needsYou)
  section('updates', updates)
  return cells
}

function ActivityEmpty(props: { title: string; message?: string }) {
  return <MobileHomeTabEmpty icon={Bell} {...props} />
}

const stylesSheet = themedStyleSheet((colors) => ({
  inset: { paddingHorizontal: spacing.lg },
  filter: { paddingHorizontal: spacing.lg, paddingBottom: spacing.sm, alignItems: 'flex-start' },
  count: { color: colors.textSecondary, fontWeight: '500' },
  // Each cell paints its slice of the card; the first and last round its corners.
  cell: { marginHorizontal: spacing.lg, backgroundColor: colors.sheetGroup, overflow: 'hidden' },
  cellFirst: { borderTopLeftRadius: radii.surface, borderTopRightRadius: radii.surface },
  cellLast: { borderBottomLeftRadius: radii.surface, borderBottomRightRadius: radii.surface }
}))
