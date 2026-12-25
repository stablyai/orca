import { recoverStructuredSessionQuestions } from '../../agent-session/lifecycle/structured-session-question-recovery'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { StructuredAgentSessionHostRequest } from '../../agent-session/installation/structured-agent-session-runtime'
import { backfillInstalledBotBackgroundChats } from '../../../bots/runs/bot-background-chat-backfill'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { getRepoHostIdentityForParts } from '../../../../shared/repository/repo-host-identity'
import { createRepoRowExecutionHostLookup } from '../../../../shared/execution-host/worktree-execution-host-resolution'
import { resolveWorktreeHostRouting } from '../catalog/worktree-launch-host-repo'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { RuntimeStructuredChatServices } from '../../agent-session/installation/runtime-structured-chat-services'

import type { RuntimeWorktreePsResult } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { ResolvedWorktreeSnapshot } from '../catalog/runtime-resolved-worktree-cache'
import type { Repo } from '../../../../shared/repository/repo-types'
import { scheduleMissingRepoGitRemoteIdentityEnrichment } from '../../../workspaces/catalog/lazy-repo-git-enrichment'
import { openAgentSessionRecordStoreOnce } from '../../agent-session/records/agent-session-record-store-slot'
import type { AgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store'
import { buildWorktreeListingPage } from '../catalog/worktree-listing-host-scope'
import {
  runtimeHiddenHostIds,
  runtimeHiddenRepos,
  runtimeVisibleRepos,
  withoutHiddenHosts
} from '../catalog/runtime-visible-catalog'
import { WorkerAutoReleaseActivity } from '../../orchestration/terminal-authority/release/worker-auto-release-activity'
import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import { isWorkspaceNotificationMuted } from '../../push/notifications/workspace-notification-mute'
import { loadWorktreePsHelpers, worktreePsView } from './worktree-ps-viewer'
import { structuredHostBotChatSweeps } from './structured-host-bot-chat-sweeps'

export abstract class OrcaRuntimeWithGetWorktreePs extends RuntimeStructuredChatServices {
  protected readonly workerAutoReleaseActivity = new WorkerAutoReleaseActivity(
    () => this._orchestrationDb
  )

  /** The task each pane was dispatched, by pane key, as `worktree.ps` rows title it. */
  listAgentTasksByPaneKey = () => this.agentOrchestrationByPaneKey() ?? {}

  /** Workspaces active in live secondary windows, so worktree.ps treats them as active too. */
  protected getSecondaryWindowActiveWorkspaces(): readonly {
    readonly hostId: ExecutionHostId
    readonly workspaceKey: string
  }[] {
    return []
  }

  async getWorktreePs(
    limit = 200,
    sourceDefaultsSupported = true,
    includeAgentWait = false,
    worktreeId?: string,
    options: {
      /** Whose terminals it counts: the owner's, and for a teammate their own too, in its Home's row. */
      viewer?: TabPerson
      /** Agents run in worktrees the sidebar hides and in the floating workspace, so an agent list keeps both. */
      agentInventory?: boolean
      /** Rows carry the host's own read state with no window: the owner's devices only (`ownsHostReadMarks`). */
      hostReadMarks?: boolean
      includeEmptyChats?: boolean
    } = {}
  ): Promise<RuntimeWorktreePsResult> {
    const { viewer = 'owner', agentInventory = false, hostReadMarks, includeEmptyChats } = options
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error('invalid_limit')
    }
    const { worktrees: resolvedWorktrees, platformByRepoId } = this.visibleResolvedWorktreeSnapshot(
      await this.listResolvedWorktreeSnapshot(),
      sourceDefaultsSupported,
      agentInventory
    )
    const freshPtyLiveness = await this.refreshPtyWorktreeRecordsFromController(resolvedWorktrees)
    const ps = await loadWorktreePsHelpers()
    const summaries = ps.buildRuntimeWorktreePsSummaries({
      store: this.store,
      resolvedWorktrees,
      platformByRepoId,
      worktreeId,
      includeFloating: agentInventory
    })
    const ptysById = this.ptysVisibleTo(viewer)
    const getSummary = worktreePsView(viewer, summaries, platformByRepoId)
    const session = this.store?.getWorkspaceSession?.()
    const chatHost = getStructuredAgentSessionHost()
    const readStructuredSummary = chatHost?.readStatusSummary
    const countedPtyIds = new Set<string>()
    const terminalTitleEvidenceByRow = ps.applyRuntimeWorktreePsTerminalActivity({
      freshPtyLiveness,
      countedPtyIds,
      leaves: this.leaves.values(),
      ptysById,
      tabs: this.tabs,
      session,
      getPaneKey: (leaf) => this.makeRuntimePaneKey(leaf),
      paneOf: (pty) => this.paneOfPty(pty),
      getTitleDisplayClear: (ptyId) => this.terminalTitles.displayClear(ptyId),
      getSummary
    })
    ps.applyRuntimeWorktreePsUnverifiableTerminals({
      countedPtyIds,
      leaves: this.leaves.values(),
      ptysById,
      getLivenessVerdict: (ptyId) => this.getPtyLivenessVerdict(ptyId),
      getSummary
    })
    const { mirroredWorktreeIdByTabId, connectedPtyEvidence, savedAgentRecords } =
      ps.applyRuntimeWorktreePsSessionActivity({
        store: this.store,
        summaries,
        repoById: new Map((this.store?.getRepos() ?? []).map((repo) => [repo.id, repo])),
        ptysById,
        tabs: this.tabs,
        paneOf: (pty) => this.paneOfPty(pty),
        getTerminalHandlesForPty: (ptyId) => this.getExistingTerminalHandlesForPtyId(ptyId),
        readChatStatus: readStructuredSummary,
        getSummary
      })
    for (const active of this.getSecondaryWindowActiveWorkspaces()) {
      const summary = getSummary(active.workspaceKey, active.hostId)
      if (summary) {
        summary.isActive = true
      }
    }
    const rowSources = ps.collectRuntimeWorktreeAgentSources({
      mirroredWorktreeIdByTabId,
      connectedPtyEvidence,
      hookSnapshots: this.paneAgentStatuses.list(undefined, savedAgentRecords),
      readStructuredSummary,
      screenMayHoldDialog: (ptyId) => this.restoredAgentDialogs.mayStand(ptyId)
    })
    ps.attachRuntimeWorktreeAgentRows({
      summaries,
      terminalTitleEvidenceByRow,
      rowSources,
      chatHost: includeEmptyChats ? chatHost : null,
      orchestrationByPaneKey: this.agentOrchestrationByPaneKey(),
      getSummary,
      conversationName: this.orchestrationSenderNames.agentRowNamer(),
      agentList: this.agentList.read(),
      agentListFallbacks: this.agentList.readFallbacks(),
      hostMarks: hostReadMarks ? this.readWindowlessMarks() : null
    })

    // Apply per-host pagination so hosts sorting last cannot disappear behind a global cap (#18104).
    const page = buildWorktreeListingPage(
      [...summaries.values()].sort(ps.compareWorktreePs),
      limit,
      withoutHiddenHosts(this.terminalHostScope.knownHostIds(), runtimeHiddenHostIds(this.store))
    )
    return includeAgentWait ? ps.attachRuntimeWorktreeAgentRowWaits(page, rowSources, this) : page
  }

  /**
   * Match desktop visibility, including imported worktrees, through the worktree.list gate.
   * `includeSidebarHidden` skips only the sidebar filter; hidden repos and ambiguous owners stay out.
   */
  protected visibleResolvedWorktreeSnapshot(
    snapshot: ResolvedWorktreeSnapshot,
    sourceDefaultsSupported = true,
    includeSidebarHidden = false
  ): ResolvedWorktreeSnapshot {
    const visibilitySettings = this.store?.getSettings()
    const sourceMatchersByRepoId = includeSidebarHidden
      ? undefined
      : this.buildRuntimeVisibilitySourceMatchersByRepoId(
          snapshot.worktrees,
          sourceDefaultsSupported,
          visibilitySettings
        )
    const hiddenRepos = runtimeHiddenRepos(this.store)
    const repos = this.store?.getRepos() ?? []
    const repoOwners = createRepoRowExecutionHostLookup(repos)
    return {
      ...snapshot,
      worktrees: snapshot.worktrees.filter((worktree) => {
        const owner = resolveWorktreeHostRouting(repos, worktree, repoOwners)
        if (owner.kind === 'ambiguous' || hiddenRepos.hasWorktree(worktree)) {
          return false
        }
        if (includeSidebarHidden) {
          return true
        }
        return this.isRuntimeWorktreeVisible(
          worktree,
          owner.kind === 'resolved'
            ? sourceMatchersByRepoId?.get(
                getRepoHostIdentityForParts(worktree.repoId, owner.hostId)
              )
            : undefined,
          sourceDefaultsSupported,
          visibilitySettings,
          repoOwners
        )
      })
    }
  }

  /** Exclude retained migration sources from client listings. */
  listVisibleRepos(): Repo[] {
    return runtimeVisibleRepos(this.store)
  }

  // One identity: enrichment calls each distinct callback, and a burst of config writes coalesces.
  private readonly onRepoIdentitiesEnriched = (): void => {
    this.invalidateResolvedWorktreeCache()
    this.notifyReposChanged()
  }

  enrichMissingRepoGitRemoteIdentities(recheckRepoId?: string): void {
    if (!this.store) {
      return
    }
    scheduleMissingRepoGitRemoteIdentityEnrichment(this.store, {
      onChanged: this.onRepoIdentitiesEnriched,
      recheckRepoId
    })
  }

  isWorkspaceNotificationMuted(workspaceId: string): boolean {
    const store = this.store
    if (!store) {
      return false
    }
    return isWorkspaceNotificationMuted(
      {
        store,
        resolvedWorktrees: this.resolvedWorktrees.peek()?.worktrees ?? null,
        cachedGitRows: (repo) => this.repoScans.cachedSuccess(repo, 'notification')?.worktrees
      },
      workspaceId
    )
  }

  /** Admission needs only the ledger; a later chat host must reuse this store. */
  async openAgentSessionRecordStore(): Promise<AgentSessionRecordStore> {
    const opened = await openAgentSessionRecordStoreOnce(this.recordStoreLocation())
    recoverStructuredSessionQuestions(this.mobileNotifications, opened)
    return opened.store
  }

  /** CI-line watches run on every host once it serves (`admit`), whether or not a chat was ever opened. */
  startPullRequestWatches(options: { admit?: boolean } = {}): void {
    void import('../../agent-session/lifecycle/pr-watch-workspace-sources').then(
      ({ startRuntimePullRequestWatches }) =>
        startRuntimePullRequestWatches(
          {
            legacySessionTabIds: this.legacyStructuredSessionTabIds,
            teammateHomeBots: this.teammateHomeBots,
            resolveRuntimeFileTarget: (selector) => this.resolveRuntimeFileTarget(selector),
            store: () => this.requireStore()
          },
          options
        )
    )
  }

  /** Defer host creation until profile paths are final and chat is used; reuse an admission-opened record store. */
  async ensureStructuredAgentSessionHost(
    request?: StructuredAgentSessionHostRequest
  ): Promise<void> {
    const { chatWorkerEvents, structuredSessionMail } = this
    const { ensureRuntimeStructuredAgentSessionHost } =
      await import('../../agent-session/installation/runtime-structured-agent-session-bootstrap')
    await ensureRuntimeStructuredAgentSessionHost(
      {
        legacySessionTabIds: this.legacyStructuredSessionTabIds,
        teammateHomeBots: this.teammateHomeBots,
        claimKeyId: this.agentSessionClaimSigner.keyId,
        requireStore: () => this.requireStore(),
        resolveRuntimeFileTarget: (selector) => this.resolveRuntimeFileTarget(selector),
        getCommitMessageAgentEnvironmentResolvers: () =>
          this.getCommitMessageAgentEnvironmentResolvers(),
        getOrchestrationDbIfAvailable: () => this.getOrchestrationDbIfAvailable?.() ?? null,
        getExistingOrchestrationDb: () => this.getExistingOrchestrationDb(),
        withOrchestrationDb: (write) => this.withOrchestrationDb(write),
        readWorkerDockSource: (source) => this._orchestrationDb?.workerDockSources.read(source),
        refreshStructuredConversationTabTitle: (workspaceId, sessionId) =>
          this.refreshStructuredConversationTabTitle(workspaceId, sessionId),
        structuredAgentCatalogDependencies: () => this.structuredAgentCatalogDependencies(),
        botStructuredSessionHostDeps: (requireStore, wire) =>
          this.botStructuredSessionHostDeps(requireStore, wire),
        usageLimitAutoContinueHostDeps: () => this.usageLimitAutoContinueHostDeps(),
        resolveStructuredAgentLaunchAccountHome: (record, purpose) =>
          this.structuredAccountHomes.resolveForRecord(record, purpose),
        // Codex's launch prepares its selected account again, so here it's only read: prepared once.
        resolveStructuredAgentSwitchAccountHome: (agent, record, permissionMode) =>
          this.resolveStructuredAgentAccountHome(agent, agent === 'codex' ? 'read' : 'launch', {
            worktree: `id:${record.location.workspaceId}`,
            location: record.location,
            launchDirectory: record.launchDirectory,
            ...(permissionMode ? { permissionMode } : {})
          }),
        prepareLaunchAccountHome: (...args) =>
          this.structuredAccountHomes.prepareForRecord(...args),
        prepareSelectedCodexHomeForChat: () => this.selectedCodexHomeForChat.prepare(),
        codexSystemDefaultHomeSelected: () =>
          this.structuredAccountHomes.codexSystemDefaultSelected(),
        onStructuredRequestFailureForErrorMail: (failure) =>
          chatWorkerEvents.requestFailed(failure),
        onStructuredIdleProviderDeathForMail: (death) => chatWorkerEvents.providerDiedIdle(death),
        onStructuredUserClosedProviderForMail: (closed) => chatWorkerEvents.closedByUser(closed),
        notifyCrewChanges: (change) => this.crewChanges.notify(change),
        onStructuredSessionStatusForMail: (summary) => structuredSessionMail.onStatus(summary),
        workerAutoReleaseActivity: this.workerAutoReleaseActivity,
        firstWorkRenameRuntime: this,
        structuredAgentStatusSinkFn: this.structuredAgentStatusSinkFn,
        onSessionTabsChanged: () => this.onWorktreeRowsChanged(),
        onStructuredSessionTabHidden: (sessionId) => structuredSessionMail.onTabHidden(sessionId),
        structuredChatMessageOwed: (sessionId, from) => structuredSessionMail.owed(sessionId, from),
        assertStructuredChatAcquireAdmissible: (record) =>
          this.cliWriterGuard.assertChatAcquireAdmissible(record),
        botAttentionDeliveryDeps: () => this.botAttentionDeliveryDeps(),
        readOrchestrationForPaneKey: (paneKey) =>
          this.agentOrchestrationProjection.getForPaneKey(paneKey),
        dispatchMobileNotification: this.dispatchMobileNotification,
        // Through the command surface, so a kept desktop banner hears its prompt settle too.
        reconcileStructuredPromptAttention: (state) =>
          this.reconcileStructuredPromptAttention(state),
        workerTurnStopReportDeps: {
          ...this.workerTurnStopReportDeps,
          chatTurnEndInferred: this.chatWorkerModelWait.turnEndInferred
        },
        // Gives installed bots' older background chats their rows once the chat host is up.
        backfillBotBackgroundChats: () =>
          backfillInstalledBotBackgroundChats(() => this.wiredBots()),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: OrcaRuntimeService is the concrete subclass of OrcaRuntimeWithGetWorktreePs.
        ...structuredHostBotChatSweeps(this as unknown as OrcaRuntimeService),
        redriveRestoredStructuredMail: () => this.redriveRestoredStructuredMail()
      },
      request
    )
    // Starts watches not yet running once the host has served: a failed first start or a teardown retries here.
    this.startPullRequestWatches()
  }
}
