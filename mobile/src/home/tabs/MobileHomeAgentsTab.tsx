import { CheckCheck, Ellipsis, SquareTerminal, Trash2 } from 'lucide-react-native'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { RefreshControl, View, type HostInstance } from 'react-native'
import {
  agentListRowsIn,
  buildAgentList,
  DEFAULT_AGENT_LIST_VIEW,
  type AgentListView
} from '../../agents/agent-list-model'
import { useAgentListView } from '../../agents/agent-list-preferences'
import type { AgentExecutionHost } from '../../agents/agent-list-rows'
import {
  AGENT_LIST_PAGE,
  buildAgentListWindow,
  settleAgentListPaging,
  toggleAgentListSection,
  GROUPS_PER_PAGE
} from '../../agents/agent-list-window'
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
import { MobileHomeAgentsBottomBar } from './MobileHomeAgentsBottomBar'
import { MobileHomeTabEmpty } from './MobileHomeTabEmpty'
import { useHomeTabComputer } from './MobileHomeTabComputer'
import { MobileHomeTabHeader, useMobileHomeTabTitle } from './MobileHomeTabHeader'
import { useWhileActive } from './use-while-active'

// The field answers every keystroke; the list filters once typing pauses.
const SEARCH_DEBOUNCE_MS = 250

const NO_GROUPS: ReadonlySet<string> = new Set()

type AgentsTabProps = {
  data: MobileHomeData
  handlers: AgentListRowHandlers
  /** The tab is showing; a hidden tab keeps its list but drops its bar. */
  active: boolean
  /** What the bar and keyboard cover, for Home's toasts. */
  onBarHeightChange: (height: number) => void
  /** Absent while no computer is connected to start one on. */
  onNewWorkspace?: () => void
}

function useTabFilters() {
  const [query, setQuery] = useState('')
  const [pickedHost, setPickedHost] = useState<string | null>(null)
  return { query, setQuery, pickedHost, setPickedHost }
}

export function MobileHomeAgentsTab(props: AgentsTabProps) {
  const t = useMobileTranslation()
  const filters = useTabFilters()
  const { view, setView, retry } = useAgentListView()
  if (view === 'error') {
    return (
      <MobileStateView
        title={t('agents.list.preferencesFailed', 'Couldn’t load agent filters')}
        action={{ label: t('common.retry', 'Retry'), onPress: retry }}
        secondaryAction={{
          label: t('agents.filterSheet.reset', 'Reset'),
          onPress: () => setView(DEFAULT_AGENT_LIST_VIEW)
        }}
      />
    )
  }
  // Bulk actions must never see all hosts while a saved filter is loading.
  if (!view) {
    return <MobileStateView loading title={t('agents.list.loading', 'Loading agents…')} />
  }
  return <AgentsTabContent {...props} view={view} setView={setView} filters={filters} />
}

function AgentsTabContent(
  props: AgentsTabProps & {
    filters: ReturnType<typeof useTabFilters>
    view: AgentListView
    setView: (next: AgentListView) => void
  }
) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { data, view, setView } = props
  const hosts = data.sortedHosts
  const { query, setQuery, pickedHost, setPickedHost } = props.filters
  const [menuOpen, setMenuOpen] = useState(false)
  const [barHeight, setBarHeight] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshes, setRefreshes] = useState(0)
  const [settledQuery, setSettledQuery] = useState(query)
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
  const activeAgentList = useWhileActive(data.agentList, props.active)
  const list = useMemo(
    () => buildAgentList(activeAgentList, { view, hostFilter, query: filterQuery }),
    [activeAgentList, view, hostFilter, filterQuery]
  )
  const { selected: executionHost, missing } = list.executionHosts
  const nameDesktops = hosts.length > 1 && hostFilter === null
  // Bulk actions reach every row the list holds, never only the shown slice.
  const listed = useMemo(() => agentListRowsIn(list.sections), [list.sections])
  const unreadRows = useMemo(() => listed.filter((row) => row.unread === true), [listed])
  const clearableRows = useMemo(() => listed.filter((row) => row.clearable), [listed])
  const clearFinished = () => props.handlers.onClear(clearableRows)
  // The Done heading's Clear reaches Done and Idle; a failed agent under Failed stays.
  const doneClearable = useMemo(
    () =>
      agentListRowsIn(
        list.sections.filter((section) => section.kind === 'done' || section.kind === 'idle')
      ).filter((row) => row.clearable),
    [list.sections]
  )
  const clearDone =
    doneClearable.length > 0 ? () => props.handlers.onClear(doneClearable) : undefined

  const trimmed = filterQuery.trim()
  const searching = trimmed !== ''
  const { groupBy, unreadOnly, showWorkers } = view
  const grouped = groupBy !== 'status' && !searching
  const scope = [hostFilter, executionHost?.computerId, executionHost?.id, executionHost?.via]
  const latchKey = [groupBy, unreadOnly, showWorkers, ...scope, refreshes].join('\u0000')
  // Normalized as the model matches it, so a trailing space or a capital keeps the pages.
  const resetKey = `${latchKey}\u0000${trimmed.toLowerCase()}`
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
          groupBy,
          searching,
          shown: paging.shown,
          groupsShown: paging.groupsShown,
          workersShown: paging.workersShown,
          openByDefault: paging.openByDefault ?? NO_GROUPS,
          disclosure: getDisclosureChoice
        })
      ),
    [list.sections, groupBy, searching, paging, props.active]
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
      return { reason: t('agents.list.loading', 'Loading agents…'), loading: true }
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
        reason: t('agents.list.readFailed', 'Unable to load agents from {{desktop}}.', { desktop }),
        loading: refreshing,
        action: refreshing
          ? undefined
          : { label: t('common.retry', 'Retry'), onPress: pullToRefresh }
      }
    }
  }
  const unavailable = missing && executionHost ? unavailableHost(executionHost) : undefined
  const hostMessage = unavailable?.reason ?? t('agents.list.noAgents', 'No agents to show')
  const emptyState = (): ReactElement => {
    if (searching && !missing) {
      return (
        <AgentsEmpty
          title={t('agents.list.noMatches', 'No agents match “{{query}}”', { query: trimmed })}
        />
      )
    }
    if (executionHost) {
      const showAll = {
        label: t('agents.list.showAllHosts', 'Show all hosts'),
        onPress: () => setView({ ...view, executionHost: null })
      }
      return (
        <MobileStateView
          icon={SquareTerminal}
          loading={unavailable?.loading}
          title={executionHost.label}
          message={hostMessage}
          action={unavailable?.action ?? showAll}
          secondaryAction={unavailable?.action && showAll}
        />
      )
    }
    // "No agents running" is only true of a computer that answered.
    if (hosts.length && !list.anyLive) {
      const awaitingDesktop = hosts.some(
        ({ id }) => (hostFilter === null || id === hostFilter) && awaitingAgents(data, id)
      )
      return awaitingDesktop ? (
        <MobileStateView loading title={t('agents.list.loading', 'Loading agents…')} />
      ) : (
        <AgentsEmpty
          title={t('agents.list.noComputerTitle', 'No computer connected')}
          message={t('agents.list.noComputerBody', 'Agents show up here once a computer connects.')}
        />
      )
    }
    const message = hosts.length
      ? t('agents.list.emptyBody', 'Start an agent in any workspace and it shows up here.')
      : t('agents.list.pairComputer', 'Pair a computer to see its agents here.')
    return (
      <AgentsEmpty title={t('agents.list.emptyTitle', 'No agents running')} message={message} />
    )
  }

  const tabTitle = useMobileHomeTabTitle()
  const title = t('home.tabs.agents', 'Agents')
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
  const shownComputer = hosts.length > 1 ? computer : null

  return (
    <>
      <MobileHomeTabHeader
        title={title}
        tabTitle={tabTitle}
        computer={shownComputer}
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
      <MobileAgentSectionList
        window={listWindow}
        groupBy={groupBy}
        hosts={hosts}
        nameDesktop={nameDesktops}
        handlers={props.handlers}
        actions={sectionActions}
        onClearDone={clearDone}
        tabTitle={tabTitle}
        empty={data.hostCatalogLoaded ? <View style={styles.content}>{emptyState()}</View> : null}
        contentContainerStyle={[
          { paddingBottom: barHeight + spacing.sm },
          isWideLayout && { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={pullToRefresh}
            tintColor={colors.textSecondary}
            colors={[colors.textSecondary]}
          />
        }
      />
      {props.active ? (
        <MobileHomeAgentsBottomBar
          query={query}
          onQueryChange={onQueryChange}
          onCoveredHeightChange={onBarHeight}
          onNewWorkspace={props.onNewWorkspace}
          computers={computerOptions}
          executionHosts={list.executionHosts}
          unavailableReason={hostMessage}
          view={view}
          onViewChange={setView}
        />
      ) : null}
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
  content: { paddingHorizontal: spacing.lg }
}))
