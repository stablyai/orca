import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import { toVisibleTabType } from '#shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  isWorktreeHostIdentity
} from '#shared/worktree/host-qualified-identity'
import type {
  RuntimeWorktreePsResult,
  RuntimeWorktreePsSummary
} from '#shared/worktree/catalog/runtime-worktree-contracts'
import { withoutCompanionCheckouts } from '#shared/worktree/visibility/companion-checkouts'
import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { THREAD_HOME_GROUP_PREFIX } from '#shared/folder-workspaces/thread-home'
import { projectGroupIdFromRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  parseWorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import { isLegacyThreadHomeFolder, isThreadFolder } from '../../repositories/thread-home'
import { runtimeHiddenHostIds, withoutHiddenHosts } from '../catalog/runtime-visible-catalog'
import { buildWorktreeListingPage } from '../catalog/worktree-listing-host-scope'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import type { RuntimeWorktreePsSummaryLookup } from './runtime-worktree-summary-paths'
import type { WorkspaceOverview, WorkspaceOverviewDeps } from './workspace-overview-contract'
import { worktreePsChatStatus } from './worktree-ps-chat-status'
import { loadWorktreePsHelpers, worktreePsView } from './worktree-ps-viewer'

type PsHelpers = Awaited<ReturnType<typeof loadWorktreePsHelpers>>

/** One listing while it is being filled in. */
type OverviewDraft = {
  ps: PsHelpers
  summaries: ReturnType<PsHelpers['buildRuntimeWorktreePsSummaries']>
  getSummary: RuntimeWorktreePsSummaryLookup
  /** The terminals this viewer may see. */
  ptysById: ReturnType<WorkspaceOverviewDeps['records']['ptysVisibleTo']>
}

/** Anything the row's owner would lose sight of without it. */
function isInUse(summary: RuntimeWorktreePsSummary): boolean {
  return Boolean(
    summary.hasHostSidebarActivity ||
    summary.agents.length ||
    summary.emptyChatAgentTypes?.length ||
    summary.isActive ||
    summary.isPinned ||
    summary.unread ||
    summary.unverifiableTerminalCount
  )
}

/** A multi-repo workspace's row covers its checkouts, as in the desktop sidebar. */
function markIdleCompanionCheckouts(
  store: WorkspaceOverviewDeps['host']['store'],
  getSummary: RuntimeWorktreePsSummaryLookup,
  worktrees: readonly ResolvedWorktree[]
): void {
  const listed = new Set(withoutCompanionCheckouts(worktrees))
  if (listed.size === worktrees.length) {
    return
  }
  for (const worktree of worktrees) {
    const summary = listed.has(worktree) ? null : getSummary(worktree.id, worktree.hostId)
    if (!summary || isInUse(summary)) {
      continue
    }
    const session = store?.getWorkspaceSession(summary.hostId ?? 'local')
    // Slept shells and chats are reachable only from this row.
    if (
      !session?.tabsByWorktree?.[worktree.id]?.length &&
      !session?.unifiedTabs?.[worktree.id]?.length
    ) {
      summary.idleCompanion = true
    }
  }
}

function matchesLocalSessionKey(key: string, worktreeId: string): boolean {
  if (
    isWorktreeHostIdentity(key) &&
    getExecutionHostIdFromWorktreeHostIdentity(key) !== LOCAL_EXECUTION_HOST_ID
  ) {
    return false
  }
  return normalizeWorkspaceSessionKeyToWorkspaceId(key) === worktreeId
}

function hasOpenEditorTab(
  worktreeId: string,
  tabs: WorkspaceOverviewDeps['tabs']['mobileSessionTabsByWorktree'],
  session: WorkspaceSessionState | null | undefined
): boolean {
  const snapshot = tabs.get(worktreeId)
  if (snapshot) {
    return snapshot.tabs.some((tab) => tab.type === 'file' || tab.type === 'markdown')
  }
  for (const [key, files] of Object.entries(session?.openFilesByWorktree ?? {})) {
    if (
      matchesLocalSessionKey(key, worktreeId) &&
      files.some((file) => file.mirroredFromRuntimeSession !== true)
    ) {
      return true
    }
  }
  for (const [key, list] of Object.entries(session?.unifiedTabs ?? {})) {
    if (
      matchesLocalSessionKey(key, worktreeId) &&
      list.some(
        (tab) =>
          (!tab.executionHostId || tab.executionHostId === LOCAL_EXECUTION_HOST_ID) &&
          toVisibleTabType(tab.contentType) === 'editor'
      )
    ) {
      return true
    }
  }
  return false
}

/** Threads without a project use Orca-managed folders, so closed ones would bury real workspaces. */
function dropClosedThreadFolders(
  summaries: OverviewDraft['summaries'],
  tabs: WorkspaceOverviewDeps['tabs']['mobileSessionTabsByWorktree'],
  getLocalSession: () => WorkspaceSessionState | null | undefined
): void {
  let localSession: WorkspaceSessionState | null | undefined
  let localSessionLoaded = false
  const readLocalSession = () => {
    if (!localSessionLoaded) {
      localSession = getLocalSession()
      localSessionLoaded = true
    }
    return localSession
  }
  for (const [key, summary] of summaries) {
    if (
      isInUse(summary) ||
      (summary.hostId && summary.hostId !== 'local') ||
      !projectGroupIdFromRepoId(summary.repoId)?.startsWith(THREAD_HOME_GROUP_PREFIX)
    ) {
      continue
    }
    const scope = parseWorkspaceKey(summary.worktreeId)
    if (scope?.type !== 'folder') {
      continue
    }
    if (
      isThreadFolder(scope.folderWorkspaceId, summary.path) ||
      (isLegacyThreadHomeFolder(summary.path) &&
        !hasOpenEditorTab(summary.worktreeId, tabs, readLocalSession()))
    ) {
      summaries.delete(key)
    }
  }
}

export class WorkspaceOverviewPart implements WorkspaceOverview {
  constructor(private readonly deps: WorkspaceOverviewDeps) {}

  async getWorktreePs(
    limit = 200,
    sourceDefaultsSupported = true,
    includeAgentWait = false,
    worktreeId?: string,
    {
      viewer = 'owner',
      agentInventory = false,
      hostReadMarks = false,
      includeEmptyChats = false
    }: {
      /** Whose terminals it counts: the owner's, and for a teammate their own too, in its Home's row. */
      viewer?: TabPerson
      /** Agents run in worktrees the sidebar hides and in the floating workspace, so an agent list keeps both. */
      agentInventory?: boolean
      /** Rows carry the host's own read state with no window: the owner's devices only (`ownsHostReadMarks`). */
      hostReadMarks?: boolean
      includeEmptyChats?: boolean
    } = {}
  ): Promise<RuntimeWorktreePsResult> {
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error('invalid_limit')
    }
    const { host, records, catalog, events, input, bots, mail } = this.deps
    const { worktrees: resolvedWorktrees, platformByRepoId } =
      catalog.visibleResolvedWorktreeSnapshot(
        await catalog.listResolvedWorktreeSnapshot(),
        sourceDefaultsSupported,
        agentInventory
      )
    const freshPtyLiveness = await this.deps
      .registry()
      .refreshPtyWorktreeRecordsFromController(resolvedWorktrees)
    const ps = await loadWorktreePsHelpers()
    const summaries = ps.buildRuntimeWorktreePsSummaries({
      store: host.store,
      resolvedWorktrees,
      platformByRepoId,
      worktreeId,
      includeFloating: agentInventory
    })
    const draft: OverviewDraft = {
      ps,
      summaries,
      ptysById: records.ptysVisibleTo(viewer),
      getSummary: worktreePsView(viewer, summaries, platformByRepoId)
    }
    const terminalTitleEvidenceByRow = this.countTerminals(draft, freshPtyLiveness)
    const rowSources = this.collectAgentSources(draft)
    const orchestration = bots.agentOrchestrationByPaneKey()
    ps.attachRuntimeWorktreeAgentRows({
      summaries,
      terminalTitleEvidenceByRow,
      rowSources,
      chatHost: includeEmptyChats && viewer === 'owner' ? getStructuredAgentSessionHost() : null,
      orchestrationByPaneKey: orchestration,
      getSummary: draft.getSummary,
      conversationName: mail.orchestrationSenderNames.agentRowNamer(),
      agentList: events.agentList.read(),
      agentListFallbacks: events.agentList.readFallbacks(),
      hostMarks: hostReadMarks ? events.readWindowlessMarks() : null,
      threadOf: hostReadMarks
        ? this.deps.threads.openStates(rowSources, orchestration, resolvedWorktrees)
        : null,
      placedAt: hostReadMarks ? (source) => this.deps.threads.placedAt(source) : null
    })
    if (!agentInventory && worktreeId === undefined) {
      dropClosedThreadFolders(summaries, this.deps.tabs.mobileSessionTabsByWorktree, () =>
        host.store?.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
      )
      markIdleCompanionCheckouts(host.store, draft.getSummary, resolvedWorktrees)
    }

    // Apply per-host pagination so hosts sorting last cannot disappear behind a global cap (#18104).
    const page = buildWorktreeListingPage(
      [...summaries.values()].sort(ps.compareWorktreePs),
      limit,
      withoutHiddenHosts(records.terminalHostScope.knownHostIds(), runtimeHiddenHostIds(host.store))
    )
    return includeAgentWait
      ? ps.attachRuntimeWorktreeAgentRowWaits(page, rowSources, { input, records })
      : page
  }

  /** Counts each terminal in its workspace's row, and returns what the titles say about agents. */
  private countTerminals(
    { ps, ptysById, getSummary }: OverviewDraft,
    freshPtyLiveness: Parameters<
      PsHelpers['applyRuntimeWorktreePsTerminalActivity']
    >[0]['freshPtyLiveness']
  ): ReturnType<PsHelpers['applyRuntimeWorktreePsTerminalActivity']> {
    const { host, records, ptyHost } = this.deps
    const countedPtyIds = new Set<string>()
    const titleEvidence = ps.applyRuntimeWorktreePsTerminalActivity({
      freshPtyLiveness,
      countedPtyIds,
      leaves: records.leaves.values(),
      ptysById,
      tabs: records.windowTabs,
      session: host.store?.getWorkspaceSession(),
      getPaneKey: (leaf) => records.makeRuntimePaneKey(leaf),
      paneOf: (pty) => records.paneOfPty(pty),
      getTitleDisplayClear: (ptyId) => records.terminalTitles.displayClear(ptyId),
      getSummary
    })
    ps.applyRuntimeWorktreePsUnverifiableTerminals({
      countedPtyIds,
      leaves: records.leaves.values(),
      ptysById,
      getLivenessVerdict: (ptyId) => ptyHost.getPtyLivenessVerdict(ptyId),
      getSummary
    })
    return titleEvidence
  }

  private collectAgentSources({
    ps,
    summaries,
    ptysById,
    getSummary
  }: OverviewDraft): ReturnType<PsHelpers['collectRuntimeWorktreeAgentSources']> {
    const { host, records, agents } = this.deps
    const chatHost = getStructuredAgentSessionHost()
    const { mirroredWorktreeIdByTabId, connectedPtyEvidence, savedAgentRecords } =
      ps.applyRuntimeWorktreePsSessionActivity({
        store: host.store,
        summaries,
        repoById: new Map((host.store?.getRepos() ?? []).map((repo) => [repo.id, repo])),
        ptysById,
        tabs: records.windowTabs,
        paneOf: (pty) => records.paneOfPty(pty),
        getTerminalHandlesForPty: (ptyId) => records.getExistingTerminalHandlesForPtyId(ptyId),
        readChatStatus: worktreePsChatStatus(chatHost),
        getSummary
      })
    this.markSecondaryWindowWorkspaces(getSummary)
    const savedSleepPaneKeys = new Set<string>()
    return ps.collectRuntimeWorktreeAgentSources({
      mirroredWorktreeIdByTabId,
      connectedPtyEvidence,
      hookSnapshots: agents.paneAgentStatuses.list(
        undefined,
        savedAgentRecords,
        savedSleepPaneKeys
      ),
      savedSleepPaneKeys,
      readStructuredSummary: chatHost?.readStatusSummary,
      screenMayHoldDialog: (ptyId) => agents.restoredAgentDialogs.mayStand(ptyId)
    })
  }

  /** The saved session names only the main window's active workspace. */
  private markSecondaryWindowWorkspaces(getSummary: RuntimeWorktreePsSummaryLookup): void {
    for (const { windowKey, live, view } of this.deps.window.windowOwnership.listWindows()
      .windows) {
      const active = view.activeWorkspace
      if (windowKey === MAIN_WINDOW_KEY || !live || !active) {
        continue
      }
      const summary = getSummary(active.workspaceKey, active.hostId)
      if (summary) {
        summary.isActive = true
      }
    }
  }
}
