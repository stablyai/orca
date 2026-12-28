import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import type { RuntimeWorktreePsResult } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { WorktreeDurableLifecycleSnapshot } from '#shared/worktree/row-display/worktree-work-state'
import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { THREAD_HOME_GROUP_PREFIX } from '#shared/folder-workspaces/thread-home'
import { projectGroupIdFromRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { isFolderWorkspaceInstanceId } from '#shared/worktree/id'
import { isThreadFolder } from '../../repositories/thread-home'
import { orchestrationReader } from '../../orchestration/db/reader-worker/orchestration-reader-client'
import { runtimeHiddenHostIds, withoutHiddenHosts } from '../catalog/runtime-visible-catalog'
import { buildWorktreeListingPage } from '../catalog/worktree-listing-host-scope'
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

/** Every thread without a project has its own folder, so finished ones would bury the real workspaces. */
function dropClosedThreadFolders(summaries: OverviewDraft['summaries']): void {
  for (const [key, summary] of summaries) {
    if (
      summary.hasHostSidebarActivity ||
      summary.agents.length ||
      summary.emptyChatAgentTypes?.length ||
      summary.isActive ||
      summary.isPinned ||
      summary.unread ||
      summary.unverifiableTerminalCount ||
      (summary.hostId && summary.hostId !== 'local') ||
      !projectGroupIdFromRepoId(summary.repoId)?.startsWith(THREAD_HOME_GROUP_PREFIX)
    ) {
      continue
    }
    const scope = parseWorkspaceKey(summary.worktreeId)
    if (scope?.type === 'folder' && isThreadFolder(scope.folderWorkspaceId, summary.path)) {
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
    ps.attachRuntimeWorktreeAgentRows({
      summaries,
      terminalTitleEvidenceByRow,
      rowSources,
      chatHost: includeEmptyChats && viewer === 'owner' ? getStructuredAgentSessionHost() : null,
      orchestrationByPaneKey: bots.agentOrchestrationByPaneKey(),
      getSummary: draft.getSummary,
      conversationName: mail.orchestrationSenderNames.agentRowNamer(),
      agentList: events.agentList.read(),
      agentListFallbacks: events.agentList.readFallbacks(),
      hostMarks: hostReadMarks ? events.readWindowlessMarks() : null
    })
    if (!agentInventory && worktreeId === undefined) {
      dropClosedThreadFolders(summaries)
    }
    const candidateWorktrees = [...summaries.values()]
      .filter(
        (row) =>
          !row.isMainWorktree &&
          row.workspaceKind !== 'folder-workspace' &&
          !row.botHome &&
          !isFolderWorkspaceInstanceId(row.worktreeId)
      )
      .map((row) => ({
        key: ps.runtimeWorktreePsRowKey(row),
        worktreeId: row.worktreeId,
        hostId: row.hostId,
        path: row.path,
        createdAt: row.createdAt,
        instanceId: row.worktreeInstanceId
      }))
    const allRegisteredWorktrees = resolvedWorktrees.map((wt) => ({
      hostId: wt.identity?.executionHostId ?? wt.hostId,
      path: wt.path
    }))
    const lifecycleEvidence = await this.readHostWorktreeLifecycleEvidence(
      ps,
      candidateWorktrees,
      allRegisteredWorktrees
    )
    ps.applyRuntimeWorktreeWorkStates({
      summaries: summaries.values(),
      dispatchStatesByKey: lifecycleEvidence.dispatchStatesByKey,
      itemStatesByKey: lifecycleEvidence.itemStatesByKey,
      evidenceUnavailable: lifecycleEvidence.unavailable
    })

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

  /** Host-scoped durable lifecycle snapshot for sidebar cards, sharing the same fail-closed evidence as `worktree.ps`. */
  async getWorktreeLifecycleSnapshot(): Promise<WorktreeDurableLifecycleSnapshot> {
    const { catalog } = this.deps
    const { worktrees: resolvedWorktrees } = catalog.visibleResolvedWorktreeSnapshot(
      await catalog.listResolvedWorktreeSnapshot(),
      true,
      false
    )
    const ps = await loadWorktreePsHelpers()
    const candidates = resolvedWorktrees
      .filter((wt) => !wt.isMainWorktree && !isFolderWorkspaceInstanceId(wt.id))
      .map((wt) => {
        const hostId = wt.identity?.executionHostId ?? wt.hostId
        return {
          key: ps.runtimeWorktreePsRowKey({ worktreeId: wt.id, hostId }),
          worktreeId: wt.id,
          hostId,
          path: wt.path,
          createdAt: wt.createdAt,
          instanceId: wt.instanceId
        }
      })
    const allRegisteredWorktrees = resolvedWorktrees.map((wt) => ({
      hostId: wt.identity?.executionHostId ?? wt.hostId,
      path: wt.path
    }))
    const evidence = await this.readHostWorktreeLifecycleEvidence(
      ps,
      candidates,
      allRegisteredWorktrees
    )
    return ps.buildWorktreeDurableLifecycleSnapshot(candidates, evidence)
  }

  private readHostWorktreeLifecycleEvidence(
    ps: PsHelpers,
    candidates: Parameters<PsHelpers['readWorktreeLifecycleEvidence']>[0]['candidates'],
    allRegisteredWorktrees: Parameters<
      PsHelpers['readWorktreeLifecycleEvidence']
    >[0]['allRegisteredWorktrees']
  ): ReturnType<PsHelpers['readWorktreeLifecycleEvidence']> {
    const { bots, orchestration } = this.deps
    return ps.readWorktreeLifecycleEvidence({
      candidates,
      allRegisteredWorktrees,
      readDispatchStates: orchestration
        ? async (targets) => {
            const db = orchestration.getExistingOrchestrationDbAsync
              ? await orchestration.getExistingOrchestrationDbAsync()
              : orchestration.getExistingOrchestrationDb()
            if (!db) {
              return { statesByKey: new Map(), unavailable: false }
            }
            return orchestrationReader().read(db, 'worktreeDispatchStates', { targets })
          }
        : null,
      existingBotItemsStore: () => bots.botItems.existingStore(false)
    })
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
