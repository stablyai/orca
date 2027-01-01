import { useMemo, useRef } from 'react'
import type { AiVaultSearchSort, AiVaultSort } from '#shared/ai-vault/contracts/ai-vault-types'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import { useAiVaultSearchFilter, useResolvedAiVaultAgents } from './ai-vault-panel-agents'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '@/store/index'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { useProjectHostSetupProjection } from '@/store/projects/use-project-host-setup-projection'
import { useRepos } from '@/store/repos/use-repository-catalog'
import { useAiVaultPanelSessions } from '../session-list/ai-vault-session-filters'
import {
  deriveAiVaultScopeSessionPaths,
  deriveAiVaultWorkspaceScopePaths
} from '../../../../../../shared/ai-vault/scanning/ai-vault-scope-paths'
import {
  countAiVaultViewAdjustments,
  DEFAULT_AI_VAULT_HIDE_EMPTY_SESSIONS
} from '../scope/ai-vault-view-defaults'
import {
  buildAiVaultProjectContext,
  createAiVaultSessionProjectResolver
} from '../scope/ai-vault-session-projects'
import { useAiVaultSessionLaunchActions } from '../session-actions/ai-vault-session-launch-actions'
import { useAiVaultOriginalPaneActions } from '../session-actions/ai-vault-original-pane-actions'
import { useAiVaultSessionRowHandlers } from '../session-actions/use-ai-vault-session-row-handlers'
import { useTranslate } from '@/i18n/use-translate'
import { AiVaultPanelHeader } from './AiVaultPanelHeader'
import { AiVaultSessionListBar, EmptySessionKind } from '../session-list/AiVaultSessionListBar'
import { aiVaultBrowseSortMenu, aiVaultSearchSortMenu } from '../scope/ai-vault-sort-options'
import { AiVaultShowMoreSessionsRow } from '../session-list/AiVaultShowMoreSessionsRow'
import { useFloatingSessionOwnerWorkspace } from '../session-list/use-floating-session-owner-workspace'
import { AiVaultSessionVirtualList } from '../session-list/AiVaultSessionVirtualList'
import { useAiVaultSessionRefresh } from '../scanning/ai-vault-session-refresh'
import { useAiVaultPanelHostScope } from '../scope/ai-vault-host-scope'
import { useAiVaultPanelScope } from '../scope/use-ai-vault-panel-scope'
import { usePersistedAiVaultViewOptions } from '../scope/use-persisted-ai-vault-view-options'
import { AgentSessionContinuationDialog } from '@/components/agent-session-continuation/AgentSessionContinuationDialog'
import { AiVaultScanIssueBanners } from '../scanning/AiVaultScanIssueBanners'
import { aiVaultScanIssueDisplayText } from '../scanning/ai-vault-scan-issue-copy'
import { blockingAiVaultScanIssue } from '#shared/ai-vault/scanning/ai-vault-scan-issue-state'
import { useAiVaultSessionDeleteAction } from '../session-actions/ai-vault-session-delete-action'
import { useAiVaultPanelSearch } from '../search/use-ai-vault-search'
import { useAiVaultPanelSearchSessions } from '../search/ai-vault-search-session'
import { aiVaultSearchScopeIdentity } from '../search/ai-vault-search-scope-identity'
import { AiVaultPanelSearch } from '../search/AiVaultPanelSearch'
import { useAiVaultResumeCatalogs } from '../session-actions/use-ai-vault-resume-catalogs'
import { useAiVaultPanelSessionResume } from '../session-actions/use-ai-vault-panel-session-resume'
import { AiVaultScanProgressStrip } from '../scanning/AiVaultScanProgressStrip'
import { useAiVaultScanProgress } from '../scanning/ai-vault-scan-progress-store'
import { aiVaultLocalScanKey } from '../../../../../../shared/ai-vault/scanning/ai-vault-local-scan-key'
import { useAiVaultPanelWorkspace } from '../scope/use-ai-vault-panel-workspace'
import { useAiVaultPanelQuery } from '../scope/use-ai-vault-panel-query'
import { useAiVaultGroupRoomRows } from './use-ai-vault-group-room-rows'
import type { AiVaultSessionListKeyboard } from '../session-list/use-ai-vault-session-keyboard-navigation'
import { useAiVaultPanelHandle, type AiVaultPanelProps } from '../scope/ai-vault-panel-handle'
import { aiVaultSearchHitHostLabels } from '../search/ai-vault-search-hit-hosts'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

function AiVaultPanelSortBar({
  searching,
  counts,
  loaded,
  sessionKind,
  onSessionKindChange,
  sort,
  searchSort,
  onSortChange,
  onSearchSortChange
}: {
  searching: boolean
  counts: Parameters<typeof AiVaultSessionListBar>[0]['counts']
  loaded: number
  sessionKind: Parameters<typeof AiVaultSessionListBar>[0]['sessionKind']
  onSessionKindChange: Parameters<typeof AiVaultSessionListBar>[0]['onSessionKindChange']
  sort: AiVaultSort
  searchSort: AiVaultSearchSort
  onSortChange: (value: AiVaultSort) => void
  onSearchSortChange: (value: AiVaultSearchSort) => void
}): React.JSX.Element {
  const t = useTranslate()
  return searching ? (
    <AiVaultSessionListBar
      counts={counts}
      sessionKind={sessionKind}
      onSessionKindChange={onSessionKindChange}
      value={searchSort}
      menu={aiVaultSearchSortMenu(t)}
      onChange={onSearchSortChange}
    />
  ) : (
    <AiVaultSessionListBar
      counts={counts}
      loaded={loaded}
      sessionKind={sessionKind}
      onSessionKindChange={onSessionKindChange}
      value={sort}
      menu={aiVaultBrowseSortMenu(t)}
      onChange={onSortChange}
    />
  )
}

export default function AiVaultPanel({
  ref,
  workspace,
  initialQuery = '',
  initialAgents,
  headerAction,
  insetGroupScrollbar,
  onSessionOpened,
  resumeHere
}: AiVaultPanelProps): React.JSX.Element {
  const t = useTranslate()
  const {
    workspaceId: activeWorktreeId,
    worktree: activeWorktree,
    repo: activeRepo
  } = useAiVaultPanelWorkspace(workspace)
  const repos = useRepos()
  const allWorktrees = useAllWorktrees()
  const projectHostSetupProjection = useProjectHostSetupProjection()
  const floatingOwner = useFloatingSessionOwnerWorkspace()
  // `/resume` continues a session in its own chat, so only a floating chat may resolve to floating.
  const floatingWorkspace =
    !resumeHere || isFloatingWorkspaceId(resumeHere.workspaceId) ? floatingOwner : null
  const resumeTargetState = useAppStore(
    useShallow((state) => ({
      projects: state.projects,
      settings: state.settings,
      folderWorkspaces: selectFolderWorkspaces(state),
      floatingWorkspace,
      projectGroups: state.projectGroups,
      repos: state.repos,
      worktreesByRepo: selectWorktreesByRepo(state)
    }))
  )
  const agentCmdOverrides = resumeTargetState.settings?.agentCmdOverrides
  const paneActions = useAiVaultOriginalPaneActions()
  const searchInputRef = useRef<HTMLInputElement>(null)
  const listKeyboardRef = useRef<AiVaultSessionListKeyboard>(null)
  const keyboardRows = onSessionOpened !== undefined
  const configuredCustomAgents = useMemo(
    () => (resumeTargetState.settings?.customAcpAgents ?? []).map((entry) => entry.id),
    [resumeTargetState.settings?.customAcpAgents]
  )
  // Why: scope depends on current workspace/project availability, so only stable view options persist.
  const {
    agents,
    availableAgents,
    allAgentsSelected,
    disabledAgents,
    sort,
    searchSort,
    group,
    sessionKind,
    historyFilters,
    hideEmptySessions,
    sessionLimit,
    setSort,
    setSearchSort,
    setSessionKind,
    setGroup,
    setHideEmptySessions,
    setSessionLimit,
    setAgentEnabled,
    setAllAgentsEnabled,
    resetViewOptions
  } = usePersistedAiVaultViewOptions(initialAgents, configuredCustomAgents)
  const { executionHostScope, onExecutionHostScopeChange, hostScopeOptions } =
    useAiVaultPanelHostScope(activeWorktreeId ?? null, resumeTargetState)
  useAiVaultResumeCatalogs(executionHostScope)
  const activeWorktreePath = activeWorktree?.path ?? null
  // Why: AI Vault ownership is cwd-based, so we must consider live worktrees across all repos.
  const activeWorktreePaths = useMemo(
    () => deriveAiVaultWorkspaceScopePaths(activeWorktree ?? null, allWorktrees),
    [activeWorktree, allWorktrees]
  )
  const projectScopeContext = useMemo(
    () =>
      buildAiVaultProjectContext({
        repos,
        worktrees: allWorktrees,
        projectHostSetupProjection,
        activeRepo,
        activeWorktree,
        sessions: []
      }),
    [activeRepo, activeWorktree, allWorktrees, projectHostSetupProjection, repos]
  )
  const activeProjectKey = projectScopeContext.activeProjectKey
  const { scope, preferredScope, handleScopeChange, collapsedGroups, toggleGroup } =
    useAiVaultPanelScope({
      activeProjectKey,
      activeWorktreePath,
      local: workspace !== undefined
    })
  const [query, setQuery, querySubmitted] = useAiVaultPanelQuery(initialQuery, {
    preferredScope,
    activeWorktreeId,
    activeProjectKey
  })
  const projectLabelByKey = projectScopeContext.projectLabelByKey
  // Sent to the scanner so scoped views surface sessions older than the global cap.
  const scopePaths = useMemo(
    () =>
      deriveAiVaultScopeSessionPaths(activeWorktree ?? null, allWorktrees, {
        scope,
        activeProjectKey,
        projectHostSetupProjection
      }),
    [activeProjectKey, activeWorktree, allWorktrees, projectHostSetupProjection, scope]
  )
  const {
    error,
    loading,
    refreshing,
    scopePending,
    refresh,
    scanResult,
    sessions: history,
    loadedSessionLimit
  } = useAiVaultSessionRefresh(scopePaths, executionHostScope, sessionLimit, scope !== 'all')
  // Send scope identity: the host owns project worktree enumeration, and hundreds of paths cannot fit a request.
  const searchWithin = useMemo(
    () =>
      aiVaultSearchScopeIdentity({
        scope,
        activeWorktreeId: activeWorktree?.id,
        activeProjectKey
      }),
    [activeProjectKey, activeWorktree?.id, scope]
  )
  const searchFilter = useAiVaultSearchFilter(
    availableAgents,
    history,
    agents,
    disabledAgents,
    initialAgents,
    allAgentsSelected
  )
  const search = useAiVaultPanelSearch(
    query,
    searchFilter.agents,
    searchWithin,
    executionHostScope,
    {
      sort: searchSort,
      submitted: querySubmitted,
      allAgentsSelected: searchFilter.allAgentsSelected
    }
  )
  const { searching, searchHits } = search
  const { listMode, stale, sessions, titleFallback, resolverSessions } =
    useAiVaultPanelSearchSessions(search, history)
  const requestedScanKey = aiVaultLocalScanKey({
    scopePaths,
    scopeOnly: scope !== 'all',
    includeAntigravityIdeSessions: true,
    limit: sessionLimit === 'unlimited' ? undefined : sessionLimit,
    unlimited: sessionLimit === 'unlimited'
  })
  const scanProgress = useAiVaultScanProgress(executionHostScope, requestedScanKey)
  const stripProgress = searching ? null : scanProgress
  // Keep session maps independent of active workspace switches and reuse cached attributions across streaming batches.
  const sessionProjectResolver = useMemo(
    () =>
      createAiVaultSessionProjectResolver({
        repos,
        worktrees: allWorktrees,
        projectHostSetupProjection
      }),
    [allWorktrees, projectHostSetupProjection, repos]
  )
  const sessionProjectById = useMemo(
    () => sessionProjectResolver.buildMap(resolverSessions),
    [resolverSessions, sessionProjectResolver]
  )
  const effectiveActiveWorktreeId = activeWorktreeId ?? activeWorktree?.id ?? null
  const {
    getSessionWorktreeInfo,
    getSessionResumeState,
    getSessionResumeActions,
    getSessionResumeInChat
  } = useAiVaultPanelSessionResume({
    sessions: resolverSessions,
    repos,
    allWorktrees,
    workspaceId: effectiveActiveWorktreeId,
    resumeTargetState,
    getSessionPaneOwnerWorkspaceId: paneActions.getSessionPaneOwnerWorkspaceId
  })
  const launchActions = useAiVaultSessionLaunchActions({
    activeWorktree: activeWorktree ?? null,
    activeWorktreeId: effectiveActiveWorktreeId,
    targetState: resumeTargetState,
    agentCmdOverrides
  })
  const { allAvailableAgents, effectiveAgents } = useResolvedAiVaultAgents({
    availableAgents,
    resolverSessions,
    agents,
    disabledAgents,
    initialAgents
  })
  // The Session History picker always hides empty sessions, so the sidebar's empty-session setting does not apply.
  const alwaysHideEmptySessions = resumeHere !== undefined
  const sidebarFilters = alwaysHideEmptySessions ? undefined : historyFilters
  const viewAdjustmentCount = countAiVaultViewAdjustments({
    agents: effectiveAgents,
    availableAgents: allAvailableAgents,
    group,
    sessionKind,
    hideEmptySessions: alwaysHideEmptySessions
      ? DEFAULT_AI_VAULT_HIDE_EMPTY_SESSIONS
      : hideEmptySessions,
    historyFilters: sidebarFilters,
    sessionLimit
  })

  const { filteredSessions, counts, groups, loadedCount } = useAiVaultPanelSessions(
    sessions,
    listMode,
    group,
    {
      query,
      agents: effectiveAgents,
      scope,
      sort: searching && searchSort === 'newest' ? 'updated' : sort,
      activeWorktreePaths,
      activeProjectKey,
      sessionProjectById,
      projectLabelByKey,
      hideEmptySessions,
      sessionKind,
      historyFilters: sidebarFilters,
      isStructuredSessionOpen: paneActions.isStructuredSessionOpen,
      getSessionResumeState,
      getSessionResumeInChat,
      alwaysHideEmptySessions,
      searchHits,
      titleFallback,
      // A group room's member rows list once, in the group's home.
      roomRows: useAiVaultGroupRoomRows()
    }
  )
  const blockingIssue = searching ? null : blockingAiVaultScanIssue(scanResult)
  const hiddenByKind = counts.all > 0 && filteredSessions.length === 0
  const searchHitHostLabels = useMemo(
    () => (searching ? aiVaultSearchHitHostLabels(filteredSessions, hostScopeOptions, t) : null),
    [filteredSessions, hostScopeOptions, searching, t]
  )

  useAiVaultPanelHandle(ref, {
    query,
    setQuery,
    changeScope: handleScopeChange,
    searchInputRef
  })

  const requestDelete = useAiVaultSessionDeleteAction({
    refresh,
    onDeleted: search.onDeleted
  })
  const rowHandlers = useAiVaultSessionRowHandlers({
    jumpToOriginalPane: paneActions.jumpToOriginalPane,
    onSessionOpened,
    copyResumeCommand: launchActions.copyResumeCommand,
    requestDelete
  })

  return (
    <div
      className="@container/ai-vault flex h-full min-h-0 flex-col bg-sidebar outline-none"
      // Clicked rows cannot focus; root focus keeps row navigation working.
      tabIndex={keyboardRows ? -1 : undefined}
      onKeyDown={
        keyboardRows
          ? (event) => {
              if (event.target === event.currentTarget) {
                listKeyboardRef.current?.handleKeyDown(event)
              }
            }
          : undefined
      }
    >
      <AiVaultPanelHeader
        query={query}
        searching={searching}
        loading={searching ? search.loading : loading}
        activeWorktreePath={activeWorktreePath}
        activeProjectKey={activeProjectKey}
        scope={scope}
        executionHostScope={executionHostScope}
        hostScopeOptions={hostScopeOptions}
        agents={effectiveAgents}
        availableAgents={allAvailableAgents}
        group={group}
        historyFilters={sidebarFilters}
        hideEmptySessions={hideEmptySessions}
        sessionLimit={sessionLimit}
        adjustmentCount={viewAdjustmentCount}
        searchInputRef={searchInputRef}
        headerAction={headerAction}
        onSearchKeyDown={
          keyboardRows ? (event) => listKeyboardRef.current?.handleKeyDown(event) : undefined
        }
        onQueryChange={setQuery}
        onScopeChange={handleScopeChange}
        onExecutionHostScopeChange={onExecutionHostScopeChange}
        onAgentEnabledChange={setAgentEnabled}
        onAllAgentsEnabledChange={(enabled) => setAllAgentsEnabled(enabled, allAvailableAgents)}
        onGroupChange={setGroup}
        onHideEmptySessionsChange={alwaysHideEmptySessions ? undefined : setHideEmptySessions}
        onSessionLimitChange={setSessionLimit}
        onReset={() => resetViewOptions(allAvailableAgents)}
        onRefresh={() => (searching ? search.retry() : void refresh({ force: true }))}
      />

      {stripProgress ? <AiVaultScanProgressStrip {...stripProgress} /> : null}

      {!searching && error ? (
        <div className="border-b border-sidebar-border px-3 py-2 text-xs text-destructive wrap-anywhere">
          {error}
        </div>
      ) : null}

      {!searching && <AiVaultScanIssueBanners scanResult={scanResult} />}
      <AiVaultPanelSortBar
        searching={searching}
        counts={counts}
        loaded={loadedCount}
        sessionKind={sessionKind}
        onSessionKindChange={setSessionKind}
        sort={sort}
        searchSort={searchSort}
        onSortChange={setSort}
        onSearchSortChange={setSearchSort}
      />
      <AiVaultPanelSearch
        search={search}
        hostOptions={hostScopeOptions}
        noAgents={effectiveAgents.length === 0}
        listed={counts.all > 0}
        listIncomplete={refreshing && !searching}
      >
        {hiddenByKind ? (
          <EmptySessionKind sessionKind={sessionKind} onSessionKindChange={setSessionKind} />
        ) : (
          (!searching || filteredSessions.length > 0 || search.loading) && (
            <AiVaultSessionVirtualList
              key={searching ? 'search' : 'history'}
              // Preserve title matches on an empty reply; a different filter or hit list starts at the top.
              resultsKey={JSON.stringify([
                sessionKind,
                sidebarFilters?.resumableOnly,
                sidebarFilters?.hideGeneratedTitles,
                listMode === 'search-hits' ? search.resultsKey : null
              ])}
              stale={stale}
              searchHits={searching ? searchHits : undefined}
              searchHitHostLabels={searchHitHostLabels}
              groups={groups}
              insetGroupScrollbar={insetGroupScrollbar}
              collapsedGroups={collapsedGroups}
              loading={searching ? search.loading : loading}
              scopePending={!searching && scopePending}
              scanProgressShown={stripProgress !== null}
              sessionsCount={searching ? filteredSessions.length : loadedCount}
              filteredSessionsCount={filteredSessions.length}
              noAgentsSelected={effectiveAgents.length === 0}
              error={error}
              blockedReason={blockingIssue && aiVaultScanIssueDisplayText(blockingIssue)}
              vaultScope={scope}
              buildResumeStartup={launchActions.buildResumeStartup}
              getSessionResumeState={getSessionResumeState}
              getSessionResumeActions={getSessionResumeActions}
              getOriginalPaneTarget={paneActions.getOriginalPaneTarget}
              isStructuredSessionOpen={paneActions.isStructuredSessionOpen}
              getSessionLiveState={paneActions.getSessionLiveState}
              getWorktreeInfo={getSessionWorktreeInfo}
              onToggleGroup={toggleGroup}
              keyboardRef={keyboardRows ? listKeyboardRef : undefined}
              query={query}
              resumeHere={resumeHere}
              onJumpToWorktree={paneActions.jumpToWorktree}
              onResume={launchActions.handleResume}
              getSessionResumeInChat={getSessionResumeInChat}
              onContinueInNewSession={launchActions.handleContinueInNewSession}
              onResumeInNewChat={launchActions.handleResumeInNewChat}
              onResumeInNewCli={launchActions.handleResumeInNewCli}
              {...rowHandlers}
            />
          )
        )}
        {!searching && (
          <AiVaultShowMoreSessionsRow
            loaded={sessions.length + (scanResult?.hiddenRowCount ?? 0)}
            loadedSessionLimit={loadedSessionLimit}
            loading={loading}
            sessionLimit={sessionLimit}
            onSessionLimitChange={setSessionLimit}
          />
        )}
      </AiVaultPanelSearch>
      {launchActions.continuationOpen && (
        <AgentSessionContinuationDialog
          open
          request={launchActions.continuationRequest}
          onOpenChange={launchActions.handleContinuationDialogOpenChange}
          onStarted={onSessionOpened}
        />
      )}
    </div>
  )
}
