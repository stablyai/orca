import { CheckCheck, ListFilter, Plus, Trash2 } from 'lucide-react-native'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  agentListRowsIn,
  buildAgentList,
  isThreadPlaceSection,
  type AgentListSection
} from '../../agents/agent-list-model'
import type { AgentListRow } from '../../agents/agent-list-rows'
import {
  AGENT_LIST_PAGE,
  buildAgentListWindow,
  isGroupedAgentList,
  settleAgentListPaging,
  toggleAgentListSection,
  GROUPS_PER_PAGE
} from '../../agents/agent-list-window'
import {
  MobileAgentSectionList,
  type AgentSectionListActions
} from '../../agents/MobileAgentSectionList'
import { ThreadsCaughtUp } from '../../agents/threads/ThreadsCaughtUp'
import { useClosedThreads } from '../../agents/threads/use-closed-threads'
import { useThreadClock } from '../../agents/threads/use-thread-clock'
import { useThreadWrites } from '../../agents/threads/use-thread-writes'
import { useAgentActivityWrites } from '../../agents/use-agent-activity-writes'
import { useAgentListRowActions } from '../../agents/use-agent-list-row-actions'
import { RefreshControl } from '../../components/list/RefreshControl'
import { TransientToast } from '../../components/feedback/TransientToast'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { MobilePairingRefusedState } from '../../components/host-connection/MobilePairingRefusedState'
import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { splitWorktreeId } from '#shared/worktree/id'
import { selectConnectableHostProfiles } from '../../host-catalog/host-catalog-selection'
import { loadHostCatalog } from '../../host-catalog/host-store'
import type { HostProfile } from '../../host-catalog/host-profile'
import { AgentsFilterSheet, agentsFilterCount } from '../../home/tabs/AgentsFilterSheet'
import { useHomeTabSearch } from '../../home/tabs/use-home-tab-search'
import { useOrderHold, useStillWhileHeld } from '../../home/tabs/use-list-order-hold'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { useAppScreenFocused } from '../../navigation/use-app-screen-focus'
import { newWorkspaceOverlayHref } from '../../new-workspace/new-workspace-overlay-route'
import { mobileSessionPathname } from '../../session/mobile-session-route'
import { useOpenMobileSession } from '../../session/use-open-mobile-session'
import { spacing } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useCalmConnectionState } from '../../transport/connection/calm-connection-state'
import { isComputerOff, isConnectionOutage } from '../../transport/connection/connection-health'
import {
  getDisclosureChoice,
  setDisclosureChoice,
  toggleDisclosure
} from '../../worktree/agent-lineage/agent-child-disclosure'
import { DEFAULT_HOST_AGENT_LIST_VIEW } from '../host-list-mode'
import type { HostScreenController } from '../use-host-screen-controller'
import { HostListHeader } from '../workspace-list/host-list-header'
import { HostSessionsEmptyState } from './HostSessionsEmptyState'
import { useHostSessionsRefetch } from './host-sessions-refetch'
import { buildHostWorktreeInfoFromController } from './host-worktree-info-from-controller'

const NO_GROUPS: ReadonlySet<string> = new Set()
const clearsHere = (row: AgentListRow) => row.clearable && !row.thread

function projectCheckoutParam(section: AgentListSection): string | undefined {
  const first = section.rows[0]
  if (!first) {
    return undefined
  }
  const repoId = splitWorktreeId(first.entry.worktreeId)?.repoId
  if (!repoId) {
    return undefined
  }
  const execHost =
    first.entry.repoHostId ?? first.entry.executionHost?.id ?? LOCAL_EXECUTION_HOST_ID
  return `checkout:${JSON.stringify([execHost, repoId])}`
}

/** Project-grouped sessions/threads view for one paired computer (`/h/[hostId]`). */
export function HostSessionsList({
  controller,
  bottomBarHeight,
  onCoveredHeightChange,
  onMenuActionsChange
}: {
  controller: HostScreenController
  bottomBarHeight: number
  onCoveredHeightChange: (height: number) => void
  onMenuActionsChange?: (actions: ActionSheetAction[]) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const routeFocused = useAppScreenFocused()
  const chatsHidden = useOptionalHostProtocolGates()?.agentSessionsHidden === true
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const {
    actions,
    bots,
    catalog,
    client,
    connState,
    displayWorktrees,
    hidden,
    hostContextOf,
    hostDisplay,
    hostId,
    insets,
    lastConnectedAt,
    router,
    state
  } = controller
  const [view, setView] = useState(DEFAULT_HOST_AGENT_LIST_VIEW)
  const [showFilters, setShowFilters] = useState(false)
  const [refreshes, setRefreshes] = useState(0)
  const [hostProfile, setHostProfile] = useState<HostProfile | null>(null)
  const { query, filterQuery, onQueryChange } = useHomeTabSearch()
  const openMobileSession = useOpenMobileSession()

  useEffect(() => {
    let cancelled = false
    void loadHostCatalog()
      .then((entries) => {
        if (!cancelled) {
          setHostProfile(
            selectConnectableHostProfiles(entries).find((entry) => entry.id === hostId) ?? null
          )
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [hostId])

  const focused = routeFocused && !hidden
  const hosts = useMemo<HostProfile[]>(() => (hostProfile ? [hostProfile] : []), [hostProfile])
  const hostRefs = useMemo(() => [{ id: hostId }], [hostId])
  const allClients = useMemo(
    () => (client && connState === 'connected' ? [{ hostId, client }] : []),
    [client, connState, hostId]
  )
  const hostStates = useMemo(() => ({ [hostId]: connState }), [connState, hostId])
  const info = useMemo(
    () =>
      buildHostWorktreeInfoFromController({
        hostId,
        worktrees: displayWorktrees,
        bots,
        hostContextOf,
        repoHostIdByRepoId: state.repoHostIdByRepoId,
        hostLabelById: state.hostLabelById,
        serverHosts: state.serverWorkspaces.hosts,
        connected: connState === 'connected',
        loaded: controller.feed ? controller.feed.kind === 'ready' : state.worktreesLoaded,
        catalogError: state.catalogError,
        readAt: catalog.readAt
      }),
    [
      bots,
      catalog.readAt,
      connState,
      controller.feed,
      displayWorktrees,
      hostContextOf,
      hostId,
      state.catalogError,
      state.hostLabelById,
      state.repoHostIdByRepoId,
      state.serverWorkspaces.hosts,
      state.worktreesLoaded
    ]
  )
  const worktreeInfo = useMemo(() => ({ [hostId]: info }), [hostId, info])
  const now = useThreadClock(focused)
  const { refetchHost, refetchThreads, refetchClosedActive } = useHostSessionsRefetch(hostId)
  const agentActivity = useAgentActivityWrites(allClients, refetchHost)
  const threadWrites = useThreadWrites(allClients, refetchThreads)
  const closedThreads = useClosedThreads(allClients, worktreeInfo, focused)
  const openSession = useCallback(
    (row: AgentListRow, withPane: boolean) => {
      if (controller.embedded) {
        const executionHost = row.entry.executionHost
          ? `&executionHost=${encodeURIComponent(row.entry.executionHost.id)}`
          : ''
        const pane = withPane ? `&paneKey=${encodeURIComponent(row.entry.agent.paneKey)}` : ''
        const target = `${mobileSessionPathname(row.hostId, row.entry.worktreeId)}?name=${encodeURIComponent(row.entry.workspaceName)}${executionHost}${pane}&${BRIDGE_OPEN_INTENT_ROUTE_PARAM}=1`
        actions.navigateFromHostList(target, withPane)
        return
      }
      openMobileSession({
        hostId: row.hostId,
        worktreeId: row.entry.worktreeId,
        name: row.entry.workspaceName,
        ...(row.entry.executionHost ? { executionHost: row.entry.executionHost.id } : {}),
        ...(withPane ? { paneKey: row.entry.agent.paneKey } : {})
      })
    },
    [actions, controller.embedded, openMobileSession]
  )
  const rowActions = useAgentListRowActions(
    {
      sortedHosts: hosts,
      allClients,
      applyAgentActivity: agentActivity.apply,
      changeThread: threadWrites.change
    },
    focused,
    { openSession }
  )
  const agentList = useMemo(
    () => ({
      hosts: hostRefs,
      hostStates,
      worktreeInfo,
      now,
      closedThreads,
      pendingActivity: agentActivity.pendingActivity,
      pendingThreads: threadWrites.pendingThreads
    }),
    [
      agentActivity.pendingActivity,
      closedThreads,
      hostRefs,
      hostStates,
      now,
      threadWrites.pendingThreads,
      worktreeInfo
    ]
  )
  const orderHold = useOrderHold(focused)
  const activeAgentList = useStillWhileHeld(agentList, orderHold.holding)
  const list = useMemo(
    () => buildAgentList(activeAgentList, { view, hostFilter: hostId, query: filterQuery }),
    [activeAgentList, filterQuery, hostId, view]
  )
  const listed = useMemo(() => agentListRowsIn(list.sections), [list.sections])
  const unreadRows = useMemo(
    () =>
      listed.filter(
        (row) => row.unread === true || (row.unread === false && row.thread?.state === 'woke')
      ),
    [listed]
  )
  const clearableRows = useMemo(
    () => (view.unreadOnly ? unreadRows : listed).filter(clearsHere),
    [listed, unreadRows, view.unreadOnly]
  )
  const doneClearable = useMemo(
    () =>
      agentListRowsIn(
        list.sections.filter((section) => section.kind === 'done' || section.kind === 'idle')
      ).filter(clearsHere),
    [list.sections]
  )
  const clears = clearableRows.length > 0 || !listed.some((row) => row.thread)
  const clearDone =
    doneClearable.length > 0 ? () => rowActions.handlers.onClear(doneClearable) : undefined
  const searching = filterQuery.trim() !== ''
  const filtered = view.unreadOnly || view.showClosed || view.projects.length > 0
  const asideOnly = list.sections.length > 0 && list.sections.every(isThreadPlaceSection)
  const grouped = isGroupedAgentList(view.groupBy) && !searching
  const latchKey = [
    hostId,
    view.groupBy,
    view.unreadOnly,
    view.showWorkers,
    view.showClosed,
    ...view.projects.map((project) => project.key),
    refreshes
  ].join('\u0000')
  const resetKey = `${latchKey}\u0000${filterQuery.trim().toLowerCase()}`
  const pagingKeys = { latchKey, resetKey }
  const [kept, setPaging] = useState(() =>
    settleAgentListPaging(null, pagingKeys, list.sections, grouped)
  )
  const paging = settleAgentListPaging(kept, pagingKeys, list.sections, grouped)
  if (paging !== kept) {
    setPaging(paging)
  }
  const listWindow = useMemo(
    () =>
      buildAgentListWindow(list.sections, {
        groupBy: view.groupBy,
        searching,
        shown: paging.shown,
        groupsShown: paging.groupsShown,
        workersShown: paging.workersShown,
        openByDefault: paging.openByDefault ?? NO_GROUPS,
        disclosure: getDisclosureChoice
      }),
    [list.sections, paging, searching, view.groupBy]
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

  useEffect(() => {
    if (!onMenuActionsChange) {
      return
    }
    const items: ActionSheetAction[] = [
      {
        id: 'mark-all-read',
        label: t('agents.options.markAllRead', 'Mark all read'),
        icon: CheckCheck,
        disabled: unreadRows.length === 0,
        closeBeforePress: true,
        onPress: () => rowActions.handlers.onSetRead(unreadRows, true)
      },
      ...(clears
        ? [
            {
              id: 'clear-finished',
              label: t('agents.options.clearFinished', 'Clear finished'),
              icon: Trash2,
              disabled: clearableRows.length === 0,
              closeBeforePress: true,
              onPress: () => rowActions.handlers.onClear(clearableRows)
            }
          ]
        : [])
    ]
    onMenuActionsChange(items)
  }, [clearableRows, clears, onMenuActionsChange, rowActions.handlers, t, unreadRows])

  const shownConnState = useCalmConnectionState(connState, lastConnectedAt, hostId)
  const canCreate = connState === 'connected' || shownConnState === 'connected'
  const refused = controller.connectionVerdict.kind === 'auth-failed'
  const offline = isConnectionOutage(controller.connectionVerdict)
  const rowsLoaded = controller.feed ? controller.feed.kind === 'ready' : state.worktreesLoaded
  const anyRead = (info.agents ?? info.lastSeenAgents) !== undefined
  const bottomInset = Math.max(bottomBarHeight, insets.bottom)
  const emptyState = (
    <HostSessionsEmptyState
      catalogError={state.catalogError}
      anyRead={anyRead}
      offline={offline}
      connectionVerdict={controller.connectionVerdict}
      redialing={controller.redialing}
      onReconnect={controller.redial}
      onRetry={() => void catalog.fetchWorktrees()}
      query={filterQuery.trim()}
      anyLive={list.anyLive}
      awaiting={!offline && !rowsLoaded && state.catalogError === null}
      filtered={filtered}
      onClearFilters={() => setView(DEFAULT_HOST_AGENT_LIST_VIEW)}
      bottomInset={bottomInset}
    />
  )
  const listHeader = (
    <>
      <HostListHeader
        connState={connState}
        offlineHelp={
          anyRead &&
          isConnectionOutage(controller.connectionVerdict) &&
          isComputerOff(controller.connectionVerdict)
            ? controller.connectionVerdict.detail
            : undefined
        }
        linkBanner={chatsHidden}
        onRepair={() => router.push('/pair-scan')}
        serverHosts={state.serverWorkspaces.hosts}
        serverRows={state.serverWorkspaces.worktrees}
        hostName={hostDisplay.title}
      />
      {asideOnly ? (
        !list.anyLive ? (
          emptyState
        ) : filtered || !rowsLoaded ? null : (
          <ThreadsCaughtUp />
        )
      ) : null}
    </>
  )
  const onNewInProject = useCallback(
    (section: AgentListSection) => {
      const project = projectCheckoutParam(section)
      router.push(newWorkspaceOverlayHref([hostId], { overHost: true, project }))
    },
    [hostId, router]
  )
  const filterCount = agentsFilterCount(view, DEFAULT_HOST_AGENT_LIST_VIEW)
  const listContentStyle = [
    { paddingBottom: bottomInset + spacing.sm },
    isWideLayout && {
      maxWidth: contentMaxWidth,
      width: '100%' as const,
      alignSelf: 'center' as const
    }
  ]

  if (refused) {
    return <MobilePairingRefusedState hostId={hostId} bottomInset={bottomInset} />
  }

  return (
    <>
      <MobileAgentSectionList
        window={listWindow}
        groupBy={view.groupBy}
        hosts={hosts}
        nameDesktop={false}
        handlers={rowActions.handlers}
        actions={sectionActions}
        onClearDone={clearDone}
        onNewInProject={canCreate ? onNewInProject : undefined}
        holdProps={orderHold.scrollProps}
        header={listHeader}
        empty={emptyState}
        contentContainerStyle={listContentStyle}
        refreshControl={
          <RefreshControl
            refreshing={catalog.refreshing}
            onRefresh={() => {
              setRefreshes((count) => count + 1)
              refetchClosedActive()
              void catalog.onRefresh()
            }}
            tintColor={colors.textSecondary}
            colors={[colors.textSecondary]}
          />
        }
      />
      <BottomSearchBar
        value={query}
        onChangeText={onQueryChange}
        placeholder={t('homeSessions.search', 'Search threads')}
        bottomInset={insets.bottom}
        hidden={hidden}
        inColumn
        leading={{
          icon: ListFilter,
          accessibilityLabel:
            filterCount === 0
              ? t('agents.filterSheet.title', 'Filter')
              : t('agents.filterSheet.activeLabel', 'Filter, {{count}} active', {
                  count: filterCount
                }),
          onPress: () => setShowFilters(true),
          badge: filterCount
        }}
        primary={
          canCreate
            ? {
                icon: Plus,
                accessibilityLabel: t('hostScreen.hostBottomBar.new', 'New'),
                onPress: actions.openNewWorktreeModal
              }
            : undefined
        }
        onCoveredHeightChange={onCoveredHeightChange}
      />
      <AgentsFilterSheet
        visible={showFilters}
        onClose={() => setShowFilters(false)}
        hosts={hosts}
        view={view}
        defaultView={DEFAULT_HOST_AGENT_LIST_VIEW}
        onViewChange={setView}
        agentList={activeAgentList}
        hostFilter={hostId}
      />
      <TransientToast {...rowActions.toast} bottomInset={bottomBarHeight} />
      {rowActions.sheet}
    </>
  )
}
