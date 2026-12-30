import { CheckCheck, Ellipsis, Trash2 } from 'lucide-react-native'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { View, type HostInstance } from 'react-native'
import { RefreshControl } from '../../components/list/RefreshControl'
import {
  agentListRowsIn,
  buildAgentList,
  DEFAULT_AGENT_LIST_VIEW,
  isThreadPlaceSection
} from '../../agents/agent-list-model'
import { loadAgentListView, saveAgentListView } from '../../agents/agent-list-preferences'
import {
  AGENT_LIST_PAGE,
  buildAgentListWindow,
  isGroupedAgentList,
  settleAgentListPaging,
  toggleAgentListSection,
  GROUPS_PER_PAGE
} from '../../agents/agent-list-window'
import type { AgentListRow } from '../../agents/agent-list-rows'
import { useActivityProjects } from '../../activity/use-activity-projects'
import type { AgentListRowHandlers } from '../../agents/MobileAgentListRows'
import {
  MobileAgentSectionList,
  type AgentSectionListActions
} from '../../agents/MobileAgentSectionList'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { hostPickerOptions } from '../../host-catalog/selection/use-connected-host-picker'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { recomputeOn } from '../../hooks/recompute-on'
import { MobileSegmentedControl } from '../../components/controls/MobileSegmentedControl'
import { useHomeWorkspaceView } from '../workspaces/use-home-workspace-view'
import { MobileHomeWorkspaces } from '../workspaces/MobileHomeWorkspaces'
import { useHomeWorkspaceSheets } from '../workspaces/use-home-workspace-sheets'
import type { HomeSessionsSegment } from './use-home-sessions-segment'
import { useSerializedStoredState } from '../../storage/use-serialized-stored-state'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import {
  getDisclosureChoice,
  setDisclosureChoice,
  toggleDisclosure
} from '../../worktree/agent-lineage/agent-child-disclosure'
import type { MobileHomeData } from '../use-mobile-home-data'
import { useClosedThreads } from '../../agents/threads/use-closed-threads'
import { ThreadsCaughtUp } from '../../agents/threads/ThreadsCaughtUp'
import { MobileHomeAgentsBottomBar } from './MobileHomeAgentsBottomBar'
import { MobileThreadsEmpty } from './MobileThreadsEmpty'
import { useHomeTabComputer } from './MobileHomeTabComputer'
import { MobileHomeTabHeader, useMobileHomeTabTitle } from './MobileHomeTabHeader'
import { useWhileActive } from './use-while-active'

// The field answers every keystroke; the list filters once typing pauses.
const SEARCH_DEBOUNCE_MS = 250

const NO_GROUPS: ReadonlySet<string> = new Set()

// A thread is marked done instead.
const clearsHere = (row: AgentListRow) => row.clearable && !row.thread

/** The Sessions tab: every agent's session, or every workspace, on every paired computer. */
export function MobileHomeAgentsTab(props: {
  data: MobileHomeData
  handlers: AgentListRowHandlers
  /** The tab is showing; a hidden tab keeps its list but drops its bar. */
  active: boolean
  /** What the bar and keyboard cover, for Home's toasts. */
  onBarHeightChange: (height: number) => void
  /** Absent while no computer is connected to start one on. */
  onNewWorkspace?: () => void
  segment: HomeSessionsSegment
  onSegmentChange: (segment: HomeSessionsSegment) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { data } = props
  const hosts = data.sortedHosts
  const stored = useSerializedStoredState(
    DEFAULT_AGENT_LIST_VIEW,
    loadAgentListView,
    saveAgentListView
  )
  const { refresh } = stored
  useEffect(() => refresh(), [refresh])
  const view = stored.value
  const workspaceView = useHomeWorkspaceView()
  const { segment } = props
  const [query, setQuery] = useState('')
  const [pickedHost, setPickedHost] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [barHeight, setBarHeight] = useState(0)
  const listShown = props.active && props.segment === 'workspaces'
  const { sheets, ...rowPresses } = useHomeWorkspaceSheets(data, listShown, barHeight)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshes, setRefreshes] = useState(0)
  const [settledQuery, setSettledQuery] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setSettledQuery(query), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [query])
  // Clearing the field restores the list at once; only typing waits.
  const filterQuery = query.trim() ? settledQuery : ''
  const onQueryChange = (next: string) => {
    setQuery(next)
    if (!next.trim()) {
      setSettledQuery('')
    }
  }
  const moreRef = useRef<HostInstance>(null)
  const { onBarHeightChange } = props
  const onBarHeight = useCallback(
    (height: number) => {
      setBarHeight(height)
      onBarHeightChange(height)
    },
    [onBarHeightChange]
  )
  // An unpaired computer's filter falls back to every computer.
  const hostFilter = hosts.some((host) => host.id === pickedHost) ? pickedHost : null
  const showsThreads = props.active && segment === 'sessions'
  const closedThreads = useClosedThreads(
    data.allClients,
    data.worktreeInfo,
    showsThreads && data.homeFocused
  )
  const agentList = useMemo(
    () => ({ ...data.agentList, closedThreads }),
    [data.agentList, closedThreads]
  )
  const activeAgentList = useWhileActive(agentList, showsThreads)
  const sessionQuery = useWhileActive(filterQuery, segment === 'sessions')
  const list = useMemo(
    () => buildAgentList(activeAgentList, { view, hostFilter, query: sessionQuery }),
    [activeAgentList, view, hostFilter, sessionQuery]
  )
  // Bulk actions reach every row the list holds, never only the shown slice.
  const listed = useMemo(() => agentListRowsIn(list.sections), [list.sections])
  const projectOf = useActivityProjects(listed, data.allClients, showsThreads && data.homeFocused)
  // Reading a thread that woke ends its mark, though nothing in it is unread.
  const unreadRows = useMemo(
    () =>
      listed.filter(
        (row) => row.unread === true || (row.unread === false && row.thread?.state === 'woke')
      ),
    [listed]
  )
  // A read coordinator can be visible solely to group its unread workers.
  const clearableRows = useMemo(
    () => (view.unreadOnly ? unreadRows : listed).filter(clearsHere),
    [listed, unreadRows, view.unreadOnly]
  )
  const clearFinished = () => props.handlers.onClear(clearableRows)
  // The Done heading's Clear reaches Done and Idle; a failed agent under Failed stays.
  const doneClearable = useMemo(
    () =>
      agentListRowsIn(
        list.sections.filter((section) => section.kind === 'done' || section.kind === 'idle')
      ).filter(clearsHere),
    [list.sections]
  )
  const clearDone =
    doneClearable.length > 0 ? () => props.handlers.onClear(doneClearable) : undefined

  const searching = filterQuery.trim() !== ''
  const filtered = view.unreadOnly || view.projects.length > 0
  // A list of threads alone has nothing to clear.
  const clears = clearableRows.length > 0 || !listed.some((row) => row.thread)
  // Nothing is open, but the user put some aside.
  const asideOnly = list.sections.length > 0 && list.sections.every(isThreadPlaceSection)
  const grouped = isGroupedAgentList(view.groupBy) && !searching
  const latchKey = [
    view.groupBy,
    view.unreadOnly,
    view.showWorkers,
    ...view.projects.map((project) => project.key),
    hostFilter,
    refreshes
  ].join('\u0000')
  // Normalized as the model matches it, so a trailing space or a capital keeps the pages.
  const resetKey = `${latchKey}\u0000${filterQuery.trim().toLowerCase()}`
  const pagingKeys = { latchKey, resetKey }
  const [kept, setPaging] = useState(() =>
    settleAgentListPaging(null, pagingKeys, list.sections, grouped)
  )
  // Settled while rendering, so a new view never draws a frame with the old one's paging.
  const paging = settleAgentListPaging(kept, pagingKeys, list.sections, grouped)
  if (paging !== kept) {
    setPaging(paging)
  }
  const listWindow = useMemo(
    () =>
      // Keyed on `paging`, which a toggle replaces with equal fields, and on return from Feed.
      recomputeOn([paging, props.active], () =>
        buildAgentListWindow(list.sections, {
          groupBy: view.groupBy,
          searching,
          shown: paging.shown,
          groupsShown: paging.groupsShown,
          workersShown: paging.workersShown,
          openByDefault: paging.openByDefault ?? NO_GROUPS,
          disclosure: getDisclosureChoice
        })
      ),
    [list.sections, view.groupBy, searching, paging, props.active]
  )
  const sectionActions = useMemo<AgentSectionListActions>(
    () => ({
      onToggle: (key) => {
        toggleDisclosure(key)
        setPaging((current) => ({ ...current }))
      },
      onToggleSection: (entry) => {
        if (entry.disclosureKey) {
          setDisclosureChoice(entry.disclosureKey, !entry.open)
        }
        setPaging((current) => toggleAgentListSection(current, entry))
      },
      onShowMore: (key, shown) =>
        setPaging((current) => ({
          ...current,
          shown: { ...current.shown, [key]: shown + AGENT_LIST_PAGE }
        })),
      onShowFewer: (key) =>
        setPaging((current) => {
          const { [key]: _shown, ...shown } = current.shown
          return { ...current, shown }
        }),
      onShowMoreWorkers: (key) =>
        setPaging((current) => ({
          ...current,
          workersShown: {
            ...current.workersShown,
            [key]: (current.workersShown[key] ?? AGENT_LIST_PAGE) + AGENT_LIST_PAGE
          }
        })),
      onShowMoreGroups: () =>
        setPaging((current) => ({ ...current, groupsShown: current.groupsShown + GROUPS_PER_PAGE }))
    }),
    []
  )
  const pullToRefresh = () => {
    setRefreshing(true)
    setRefreshes((count) => count + 1)
    void data
      .refreshAgents(segment === 'sessions' ? hostFilter : null)
      .finally(() => setRefreshing(false))
  }
  const setView = (next: typeof view) => {
    stored.setValue(next)
    stored.persist(next)
  }

  const menuGroups: ActionSheetAction[][] = [
    [
      {
        id: 'mark-all-read',
        label: t('agents.options.markAllRead', 'Mark all read'),
        icon: CheckCheck,
        disabled: unreadRows.length === 0,
        onPress: () => props.handlers.onSetRead(unreadRows, true)
      },
      ...(clears
        ? [
            {
              id: 'clear-finished',
              label: t('agents.options.clearFinished', 'Clear finished'),
              icon: Trash2,
              disabled: clearableRows.length === 0,
              onPress: clearFinished
            }
          ]
        : [])
    ]
  ]

  const filteredHosts = hosts.filter((host) => hostFilter === null || host.id === hostFilter)
  // A computer still dialing, or connected with its first list read pending, may yet have agents.
  const awaitingDesktop = filteredHosts.some((host) =>
    data.hostStates[host.id] === 'connected'
      ? !data.worktreeInfo[host.id]?.catalogUnavailable
      : !data.unreachableHosts.has(host.id)
  )
  const stillReading = filteredHosts.some(({ id }) =>
    data.hostStates[id] === 'connected'
      ? !data.worktreeInfo[id]?.agents && !data.worktreeInfo[id]?.catalogUnavailable
      : !data.unreachableHosts.has(id)
  )
  const emptyState = (
    <View style={styles.content}>
      <MobileThreadsEmpty
        query={filterQuery.trim()}
        paired={hosts.length > 0}
        anyLive={list.anyLive}
        awaiting={awaitingDesktop}
        filtered={filtered}
        onClearFilters={() => setView({ ...view, unreadOnly: false, projects: [] })}
      />
    </View>
  )

  const tabTitle = useMobileHomeTabTitle()
  const title = t('home.tabs.sessions', 'Threads')
  const segments = [
    { value: 'sessions' as const, label: t('home.tabs.sessions', 'Threads') },
    { value: 'workspaces' as const, label: t('homeSessions.segments.workspaces', 'Workspaces') }
  ]
  const listContentStyle = [
    { paddingBottom: barHeight + spacing.sm },
    isWideLayout && {
      maxWidth: contentMaxWidth,
      width: '100%' as const,
      alignSelf: 'center' as const
    }
  ]
  const refreshControl = (
    <RefreshControl
      refreshing={refreshing}
      onRefresh={pullToRefresh}
      tintColor={colors.textSecondary}
      colors={[colors.textSecondary]}
    />
  )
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
  // One computer has nothing to choose between, and its agents need no name.
  // Workspaces chooses its computers in Workspace options, as a desktop's list chooses hosts.
  const shownComputer = hosts.length > 1 && segment === 'sessions' ? computer : null

  return (
    <>
      <MobileHomeTabHeader
        title={title}
        tabTitle={tabTitle}
        computer={shownComputer}
        trailing={
          segment === 'sessions' ? (
            <NavBarButton
              ref={moreRef}
              icon={Ellipsis}
              accessibilityLabel={t('agents.options.more', 'More')}
              active={menuOpen}
              onPress={() => setMenuOpen(true)}
            />
          ) : null
        }
      />
      <View style={styles.segments}>
        <MobileSegmentedControl
          segments={segments}
          selected={segment}
          onSelect={props.onSegmentChange}
          fill
          tabs
          testIDPrefix="sessions-segment-"
        />
      </View>
      {segment === 'workspaces' && !workspaceView.ready ? (
        <MobileStateView loading title={t('homeWorkspaces.loading', 'Loading workspaces…')} />
      ) : segment === 'workspaces' ? (
        <MobileHomeWorkspaces
          data={data}
          active={props.active}
          query={query}
          search={filterQuery}
          onQueryChange={onQueryChange}
          workspaceView={workspaceView}
          tabTitle={tabTitle}
          refreshControl={refreshControl}
          contentContainerStyle={listContentStyle}
          onCoveredHeightChange={onBarHeight}
          onNewWorkspace={props.onNewWorkspace}
          rowPresses={rowPresses}
        />
      ) : (
        <MobileAgentSectionList
          window={listWindow}
          groupBy={view.groupBy}
          hosts={hosts}
          nameDesktop={list.nameDesktop}
          handlers={props.handlers}
          projectOf={projectOf}
          actions={sectionActions}
          onClearDone={clearDone}
          tabTitle={tabTitle}
          header={
            data.hostCatalogLoaded && asideOnly ? (
              !list.anyLive ? (
                emptyState
              ) : filtered || stillReading ? null : (
                <ThreadsCaughtUp />
              )
            ) : null
          }
          empty={data.hostCatalogLoaded ? emptyState : null}
          contentContainerStyle={listContentStyle}
          refreshControl={refreshControl}
        />
      )}
      {props.active && segment === 'sessions' ? (
        <MobileHomeAgentsBottomBar
          query={query}
          onQueryChange={onQueryChange}
          onCoveredHeightChange={onBarHeight}
          onNewWorkspace={props.onNewWorkspace}
          hosts={hosts}
          view={view}
          onViewChange={setView}
          agentList={activeAgentList}
          hostFilter={hostFilter}
        />
      ) : null}
      <PullDownMenu
        visible={menuOpen}
        anchorRef={moreRef}
        groups={menuGroups}
        onClose={() => setMenuOpen(false)}
      />
      {picker}
      {sheets}
    </>
  )
}

// The picker's value for every computer at once; host ids are never empty.
const ALL_COMPUTERS = ''

const stylesSheet = themedStyleSheet(() => ({
  content: { paddingHorizontal: spacing.lg },
  segments: { paddingHorizontal: spacing.lg, paddingBottom: spacing.sm }
}))
