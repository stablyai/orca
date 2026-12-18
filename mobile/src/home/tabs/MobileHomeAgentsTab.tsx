import { CheckCheck, Ellipsis, SquareTerminal, Trash2 } from 'lucide-react-native'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { RefreshControl, View, type HostInstance } from 'react-native'
import {
  agentListRowsIn,
  buildAgentList,
  DEFAULT_AGENT_LIST_VIEW,
  type AgentListSection
} from '../../agents/agent-list-model'
import { useAgentListView } from '../../agents/agent-list-preferences'
import type { AgentExecutionHost } from '../../agents/agent-list-rows'
import { useAgentListWindow } from '../../agents/use-agent-list-window'
import type { AgentListRowHandlers } from '../../agents/MobileAgentListRows'
import { MobileAgentSectionList } from '../../agents/MobileAgentSectionList'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { hostPickerOptions } from '../../host-catalog/selection/use-connected-host-picker'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { MobileSegmentedControl } from '../../components/controls/MobileSegmentedControl'
import { useHomeWorkspaceView } from '../workspaces/use-home-workspace-view'
import { MobileHomeWorkspaces } from '../workspaces/MobileHomeWorkspaces'
import type { HomeSessionsSegment } from './use-home-sessions-segment'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import type { MobileHomeData } from '../use-mobile-home-data'
import { MobileHomeAgentsBottomBar } from './MobileHomeAgentsBottomBar'
import { MobileHomeTabEmpty } from './MobileHomeTabEmpty'
import { useHomeTabComputer } from './MobileHomeTabComputer'
import { MobileHomeTabHeader, useMobileHomeTabTitle } from './MobileHomeTabHeader'
import { useWhileActive } from './use-while-active'

// The field answers every keystroke; the list filters once typing pauses.
const SEARCH_DEBOUNCE_MS = 250

const NO_SECTIONS: readonly AgentListSection[] = []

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
  const { data, segment } = props
  const hosts = data.sortedHosts
  const { view, failed, isTemporary, setView, retry, showAll } = useAgentListView()
  const sessionsReady = segment === 'sessions' && view !== null
  const workspaceView = useHomeWorkspaceView()
  const [query, setQuery] = useState('')
  const [pickedHost, setPickedHost] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [barHeight, setBarHeight] = useState(0)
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
  const barVisible =
    props.active && (segment === 'workspaces' ? workspaceView.ready : sessionsReady)
  useEffect(() => {
    if (!barVisible) {
      onBarHeight(0)
    }
  }, [barVisible, onBarHeight])
  // An unpaired computer's filter falls back to every computer.
  const hostFilter = hosts.some((host) => host.id === pickedHost) ? pickedHost : null
  const activeAgentList = useWhileActive(data.agentList, props.active && sessionsReady)
  const sessionQuery = useWhileActive(filterQuery, segment === 'sessions')
  const list = useMemo(
    () =>
      view ? buildAgentList(activeAgentList, { view, hostFilter, query: sessionQuery }) : null,
    [activeAgentList, view, hostFilter, sessionQuery]
  )
  const { selected: executionHost, missing } = list?.executionHosts ?? {}
  const sections = list?.sections ?? NO_SECTIONS
  const nameDesktops = hosts.length > 1 && hostFilter === null
  // Bulk actions reach every row the list holds, never only the shown slice.
  const listed = useMemo(() => agentListRowsIn(sections), [sections])
  const unreadRows = useMemo(() => listed.filter((row) => row.unread === true), [listed])
  const clearableRows = useMemo(() => listed.filter((row) => row.clearable), [listed])
  const clearFinished = () => props.handlers.onClear(clearableRows)
  // The Done heading's Clear reaches Done and Idle; a failed agent under Failed stays.
  const doneClearable = useMemo(
    () =>
      agentListRowsIn(
        sections.filter((section) => section.kind === 'done' || section.kind === 'idle')
      ).filter((row) => row.clearable),
    [sections]
  )
  const clearDone =
    doneClearable.length > 0 ? () => props.handlers.onClear(doneClearable) : undefined

  const trimmed = sessionQuery.trim()
  const searching = trimmed !== ''
  const { groupBy, unreadOnly, showWorkers } = view ?? DEFAULT_AGENT_LIST_VIEW
  const scope = [hostFilter, executionHost?.computerId, executionHost?.id, executionHost?.via]
  const latchKey = [groupBy, unreadOnly, showWorkers, ...scope, refreshes].join('\u0000')
  // Normalized as the model matches it, so a trailing space or a capital keeps the pages.
  const resetKey = `${latchKey}\u0000${trimmed.toLowerCase()}`

  const { listWindow, sectionActions } = useAgentListWindow(sections, {
    groupBy,
    searching,
    active: props.active,
    latchKey,
    resetKey
  })
  const pullToRefresh = () => {
    setRefreshing(true)
    setRefreshes((count) => count + 1)
    void data.refreshAgents().finally(() => setRefreshing(false))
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
      {
        id: 'clear-finished',
        label: t('agents.options.clearFinished', 'Clear finished'),
        icon: Trash2,
        disabled: clearableRows.length === 0,
        onPress: clearFinished
      }
    ]
  ]

  const allComputers = t('agents.filterSheet.allComputers', 'All computers')
  function unavailableHost({ computerId, id, via }: AgentExecutionHost) {
    const desktop = hosts.find((host) => host.id === computerId)?.name
    if (desktop === undefined) {
      return { reason: t('agents.list.unavailableComputer', 'The paired computer is unavailable.') }
    }
    if (hostFilter !== null && hostFilter !== computerId) {
      return {
        reason: t('agents.list.otherComputer', 'Choose All computers to include this host.'),
        action: { label: allComputers, onPress: () => setPickedHost(null) }
      }
    }
    if (awaitingAgents(data, computerId)) {
      return { reason: t('homeSessions.loading', 'Loading sessions…'), loading: true }
    }
    if (data.hostStates[computerId] !== 'connected') {
      return { reason: t('agents.list.notConnected', 'Not connected to {{desktop}}', { desktop }) }
    }
    const info = data.worktreeInfo[computerId]
    const tooLarge = info?.tooLargeHosts?.find(({ hostId }) => hostId === (via ?? id))
    if (tooLarge) {
      return {
        reason: t('components.hostCard.serverTooLarge', '{{name}}: too many workspaces to list', {
          name: tooLarge.label
        })
      }
    }
    if (info?.catalogUnavailable) {
      return {
        reason: t('agents.list.readFailed', 'Unable to load sessions from {{desktop}}.', {
          desktop
        }),
        loading: refreshing,
        action: refreshing
          ? undefined
          : { label: t('common.retry', 'Retry'), onPress: pullToRefresh }
      }
    }
  }
  const unavailable = missing && executionHost ? unavailableHost(executionHost) : undefined
  const hostMessage = unavailable?.reason ?? t('agents.list.noSessions', 'No sessions to show')
  const emptyState = (): ReactElement => {
    if (searching && !missing) {
      return (
        <AgentsEmpty
          title={t('homeSessions.noMatches', 'No sessions match “{{query}}”', { query: trimmed })}
        />
      )
    }
    if (executionHost && view) {
      const clearHost = {
        label: t('agents.list.showAllHosts', 'Show all hosts'),
        onPress: () => setView({ ...view, executionHost: null })
      }
      return (
        <MobileStateView
          icon={SquareTerminal}
          loading={unavailable?.loading}
          title={executionHost.label}
          message={hostMessage}
          action={unavailable?.action ?? clearHost}
          secondaryAction={unavailable?.action && clearHost}
        />
      )
    }
    if (hosts.length === 0) {
      return (
        <AgentsEmpty
          title={t('homeSessions.emptyTitle', 'No sessions yet')}
          message={t('homeSessions.pairComputer', 'Pair a computer to see its sessions here.')}
        />
      )
    }
    if (!list?.anyLive) {
      const awaitingDesktop = hosts.some(
        ({ id }) => (hostFilter === null || id === hostFilter) && awaitingAgents(data, id)
      )
      return awaitingDesktop ? (
        <MobileStateView loading title={t('homeSessions.loading', 'Loading sessions…')} />
      ) : (
        <AgentsEmpty
          title={t('agents.list.noComputerTitle', 'No computer connected')}
          message={t(
            'homeSessions.noComputerBody',
            'Sessions show up here once a computer connects.'
          )}
        />
      )
    }
    return (
      <AgentsEmpty
        title={t('homeSessions.emptyTitle', 'No sessions yet')}
        message={t('homeSessions.emptyBody', 'Start an agent and its session shows up here.')}
      />
    )
  }

  const tabTitle = useMobileHomeTabTitle()
  const title = t('home.tabs.sessions', 'Sessions')
  const segments = [
    { value: 'sessions' as const, label: t('home.tabs.sessions', 'Sessions') },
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
  const filteredTitle = useHostDisplay(hosts.find((host) => host.id === hostFilter) ?? null).title
  const label = hostFilter === null ? allComputers : filteredTitle
  const computerOptions = useMemo(() => hostPickerOptions(t, [...hosts]), [hosts, t])
  const { computer, picker } = useHomeTabComputer({
    label,
    state: hostFilter === null ? null : (data.hostStates[hostFilter] ?? 'disconnected'),
    pickerTitle: t('agents.filterSheet.computer', 'Computer'),
    options: [{ value: ALL_COMPUTERS, label: allComputers }, ...computerOptions],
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
          sessionsReady ? (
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
        />
      ) : failed ? (
        <MobileStateView
          title={t('agents.list.preferencesFailed', 'Couldn’t load session filters')}
          message={t(
            'agents.list.temporaryFilters',
            'If you show all hosts, filter changes are temporary until you reset the filters.'
          )}
          action={{ label: t('common.retry', 'Retry'), onPress: retry }}
          secondaryAction={{
            label: t('agents.list.showAllHosts', 'Show all hosts'),
            onPress: showAll
          }}
        />
      ) : !view ? (
        <MobileStateView loading title={t('homeSessions.loading', 'Loading sessions…')} />
      ) : (
        <MobileAgentSectionList
          window={listWindow}
          groupBy={view.groupBy}
          hosts={hosts}
          nameDesktop={nameDesktops}
          handlers={props.handlers}
          actions={sectionActions}
          onClearDone={clearDone}
          tabTitle={tabTitle}
          empty={data.hostCatalogLoaded ? <View style={styles.content}>{emptyState()}</View> : null}
          contentContainerStyle={listContentStyle}
          refreshControl={refreshControl}
        />
      )}
      {props.active && sessionsReady && list ? (
        <MobileHomeAgentsBottomBar
          query={query}
          onQueryChange={onQueryChange}
          onCoveredHeightChange={onBarHeight}
          onNewWorkspace={props.onNewWorkspace}
          computers={computerOptions}
          executionHosts={list.executionHosts}
          unavailableReason={hostMessage}
          view={view}
          isTemporary={isTemporary}
          onViewChange={setView}
        />
      ) : null}
      <PullDownMenu
        visible={sessionsReady && menuOpen}
        anchorRef={moreRef}
        groups={menuGroups}
        onClose={() => setMenuOpen(false)}
      />
      {picker}
    </>
  )
}

// The picker's value for every computer at once; host ids are never empty.
const ALL_COMPUTERS = ''

function awaitingAgents(data: MobileHomeData, id: string): boolean {
  return data.hostStates[id] === 'connected'
    ? !data.worktreeInfo[id]?.catalogUnavailable && !data.worktreeInfo[id]?.agents
    : !data.unreachableHosts.has(id)
}

function AgentsEmpty(props: { title: string; message?: string }) {
  return <MobileHomeTabEmpty icon={SquareTerminal} {...props} />
}

const stylesSheet = themedStyleSheet(() => ({
  content: { paddingHorizontal: spacing.lg },
  segments: { paddingHorizontal: spacing.lg, paddingBottom: spacing.sm }
}))
