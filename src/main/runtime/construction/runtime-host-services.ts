import { PtyControllerListings } from '../terminal/lifecycle/pty-controller-listings'
import { OrcaRuntimeWithTerminalDrivers } from '../terminal/driver/terminal-driver-resources'
import { PaneAgentStatuses } from '../agent-session/status/pane-agent-statuses'
import type { AgentProviderSessionMetadata } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { windowStatusReplicaPool } from '../session-graph/window-status-replica-pool'
import type { WorkspaceSessionPartitionId } from '../../../shared/workspace-session/teammate-homes-session-partition'
import type { ClaudeAccountSelectedHandler } from '../../../shared/agent-accounts/managed-account-types'
import type * as Calls from './runtime-host-service-calls'
import type { RuntimeConstructionBindings as HostBindings } from './runtime-construction-dependencies'
import type {
  LegacyWorkerTerminalAdoption,
  LegacyWorkerTerminalRollback
} from '../orchestration/terminal-authority/legacy-worker-terminal-surface'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { ResolvedWorktree } from '../workspaces/catalog/runtime-worktree-path-identity'
import {
  confirmRunTerminalShellAlone,
  readRunTerminalClientUse
} from '../terminal/lifecycle/run-terminal-client-use'
import { ALL_EXECUTION_HOSTS_SCOPE } from '../../../shared/execution-host/execution-host'
import { RuntimePreservedBranchCleanup } from '../repositories/runtime-preserved-branch-cleanup'
import type * as CompatibilityAuthority from '../orchestration/terminal-authority/orchestration-compatibility-authority'
import { RuntimeLegacyWorkerTerminalRecoveryPersistence } from '../orchestration/terminal-authority/runtime-legacy-worker-terminal-recovery-persistence'
import { RuntimeLegacyWorkerTerminalRecoveryController } from '../orchestration/terminal-authority/runtime-legacy-worker-terminal-recovery-controller'
import { RuntimeAccountController } from '../agent-session/environment/runtime-account-controller'
import { createLazyMobileSpeechOwners } from '../speech/lazy-mobile-speech-owners'
import { RuntimeProjectGroupController } from '../repositories/runtime-project-group-controller'
import { RuntimeWorkspaceSessionController } from '../workspaces/session-hosts/runtime-workspace-session-controller'
import { ClaudeAgentTeamsService } from '../terminal/agent-teams/claude-agent-teams-service'
import { LazyRuntimeAiVaultCommands } from './lazy-runtime-host-controllers'
import { RuntimeRepositoryCommands } from '../repositories/runtime-repository-commands'
import { teardownFolderWorkspacePtys } from '../workspaces/removal/folder-workspace-pty-teardown'
import { countRepoTerminalsNotKnownExited } from '../workspaces/removal/project-removal-impact'
import { OrchestrationSshAttachments } from '../orchestration/terminal-authority/orchestration-ssh-attachments'

export abstract class RuntimeHostServices extends OrcaRuntimeWithTerminalDrivers {
  protected abstract finishGroupFolderCreation(
    ...args: Parameters<Calls.FinishGroupFolderCreation>
  ): ReturnType<Calls.FinishGroupFolderCreation>
  declare acquireFileWatcherRemoval: Calls.AcquireFileWatcherRemoval
  protected abstract tryGetWorkspaceSessionHostIdForWorktree(
    worktreeId: string
  ): WorkspaceSessionPartitionId | null
  protected abstract readonly legacyWorkerAdoption: LegacyWorkerTerminalAdoption
  protected abstract readonly legacyWorkerRollback: LegacyWorkerTerminalRollback
  protected abstract hasExactPersistedTerminalSurfaceIdentity(
    ...args: Calls.HasExactPersistedTerminalSurfaceIdentityArgs
  ): Calls.HasExactPersistedTerminalSurfaceIdentityResult
  protected abstract hasExactTerminalSurfaceIdentity(
    ...args: Calls.HasExactTerminalSurfaceIdentityArgs
  ): Calls.HasExactTerminalSurfaceIdentityResult
  abstract onPtyExit(...args: Calls.OnPtyExitArgs): Calls.OnPtyExitResult
  abstract reconcileLegacyWorkerTerminals(
    ...args: Calls.ReconcileLegacyWorkerTerminalsArgs
  ): Calls.ReconcileLegacyWorkerTerminalsResult
  protected abstract updateLegacyWorkerTerminalRecoveryRetry(
    ...args: Calls.UpdateLegacyWorkerTerminalRecoveryRetryArgs
  ): Calls.UpdateLegacyWorkerTerminalRecoveryRetryResult

  protected abstract folderWorkspaceToResolvedWorktree(
    folderWorkspace: FolderWorkspace
  ): ResolvedWorktree

  readonly preservedBranchCleanup = new RuntimePreservedBranchCleanup(() =>
    this.store ? this.requireStore() : null
  )

  protected getPaneAgentIdentityFn: HostBindings['getPaneAgentIdentity'] | null = null

  readonly getAgentStatusSnapshotFn!: HostBindings['getAgentStatusSnapshot'] | null

  protected readonly structuredAgentStatusSinkFn!: HostBindings['structuredAgentStatusSink'] | null

  readonly readObservedAgentStatusPaneIdentityFn!: HostBindings['readObservedAgentStatusPaneIdentity']

  protected readonly getAgentProviderSessionSnapshotFn!:
    | HostBindings['getAgentProviderSessionSnapshot']
    | null

  protected readonly getAgentProviderSessionRowsForSessionFn!:
    | HostBindings['getAgentProviderSessionRowsForSession']
    | null

  protected readonly getAgentProviderSessionRowsForPaneFn!:
    | HostBindings['getAgentProviderSessionRowsForPane']
    | null

  protected readonly paneAgentStatuses = new PaneAgentStatuses({
    getIdentityReader: () => this.getPaneAgentIdentityFn,
    allRows: () =>
      this.getAgentProviderSessionSnapshotFn?.() ?? this.getAgentStatusSnapshotFn?.() ?? [],
    hookRowsOfPane: (paneKey) => this.getAgentProviderSessionRowsForPaneFn?.(paneKey),
    windowStatusOfPane: (paneKey) =>
      this.authoritativeWindowId ? windowStatusReplicaPool(this).get(paneKey) : undefined
  })

  readPaneAgentIdentity(
    ...args: Parameters<PaneAgentStatuses['readIdentity']>
  ): ReturnType<PaneAgentStatuses['readIdentity']> {
    return this.paneAgentStatuses.readIdentity(...args)
  }

  /** `getAgentStatusSnapshotFn`'s rows for these panes only, without copying every pane's. */
  readAgentStatusOfPanes(paneKeys: readonly string[]): AgentStatusIpcPayload[] {
    return this.paneAgentStatuses.list(
      paneKeys.flatMap((paneKey) => this.getAgentStatusSnapshotForPaneFn?.(paneKey) ?? [])
    )
  }

  getAgentRowsForProviderSession(
    agent: string,
    session: AgentProviderSessionMetadata
  ): AgentStatusIpcPayload[] {
    return this.getAgentProviderSessionRowsForSessionFn?.(agent, session) ?? []
  }

  /** Includes resume-identity-only provider rows. */
  getAgentProviderSessionRows(tabId?: string): AgentStatusIpcPayload[] {
    return this.getAgentProviderSessionSnapshotFn?.(tabId) ?? []
  }

  getAgentStatusRowsForPane(paneKey: string): AgentStatusIpcPayload[] {
    return this.getAgentProviderSessionRowsForPaneFn?.(paneKey) ?? []
  }

  protected readonly getLocalProviderFn!: HostBindings['getLocalProvider'] | null

  readonly onPtyStopped!: HostBindings['onPtyStopped'] | null

  protected readonly onTerminalAgentStatus!: HostBindings['onTerminalAgentStatus'] | null

  protected readonly onTerminalProgramStatusFacet!:
    | HostBindings['onTerminalProgramStatusFacet']
    | null

  protected readonly onTerminalSideEffects!: HostBindings['onTerminalSideEffects'] | null

  protected readonly onClaudeTerminalEvidence!: HostBindings['onClaudeTerminalEvidence'] | null

  readTerminalClientUse(ptyId: string): 'used' | 'unused' | 'unknown' {
    return readRunTerminalClientUse(this, ptyId)
  }

  confirmTerminalShellAlone(ptyId: string): Promise<boolean> {
    return confirmRunTerminalShellAlone(this.ptyController, ptyId)
  }

  protected readonly attestAgentHookCompatibilityAuthorityFn!:
    | HostBindings['attestAgentHookCompatibilityAuthority']
    | null

  protected readonly retireAgentHookCompatibilityAuthorityFn!:
    | HostBindings['retireAgentHookCompatibilityAuthority']
    | null

  protected retireUserClosedPaneResumeFn: HostBindings['retireUserClosedPaneResume'] | null = null

  protected readonly checkHookAgentPresenceFn!: HostBindings['checkHookAgentPresence'] | null

  protected readonly reconcileAgentStatusForEndedProcessFn!:
    | HostBindings['reconcileAgentStatusForEndedProcess']
    | null

  protected readonly forgetHookAgentExitFn!: HostBindings['forgetHookAgentExit'] | null

  protected readonly dropAgentStatusForRemovedWorktreeFn!:
    | HostBindings['dropAgentStatusForRemovedWorktree']
    | null

  protected readonly canRecoverPersistentLocalPtysFn!: HostBindings['canRecoverPersistentLocalPtys']

  declare protected readonly getPairedDeviceNameFn: HostBindings['getPairedDeviceName']

  protected readonly buildAgentHookPtyEnv!: HostBindings['buildAgentHookPtyEnv'] | null

  protected readonly getDesktopWindowStatusFn!: HostBindings['getDesktopWindowStatus']

  protected readonly prepareAiVaultSessionResumeFn!:
    | HostBindings['prepareAiVaultSessionResume']
    | null

  protected readonly prepareCodexStructuredLaunchFn!:
    | HostBindings['prepareCodexStructuredLaunch']
    | null

  protected readonly resolveCodexStructuredLaunchHomeFn!:
    | HostBindings['resolveCodexStructuredLaunchHome']
    | null

  protected readonly prepareCodexCatalogProbeHomeFn!:
    | HostBindings['prepareCodexCatalogProbeHome']
    | null

  protected readonly agentSessionClaimSigner!: HostBindings['agentSessionClaimSigner']

  readonly orchestrationSshAttachments = new OrchestrationSshAttachments(() =>
    this.crewChanges.notify()
  )

  protected readonly legacyWorkerRecoveryPersistence =
    new RuntimeLegacyWorkerTerminalRecoveryPersistence(
      () => this.store,
      () => this.getExistingOrchestrationDb(),
      (worktreeId) => this.tryGetWorkspaceSessionHostIdForWorktree(worktreeId)
    )

  protected readonly legacyWorkerRecovery = new RuntimeLegacyWorkerTerminalRecoveryController({
    getExistingOrchestrationDb: () => this.getExistingOrchestrationDbForReceipts(),
    preparePlan: (dispatchIds) => this.legacyWorkerRecoveryPersistence.prepare(dispatchIds),
    resolveWorkspace: async (candidate) => {
      const scope = await this.resolveTerminalWorkspaceLaunchScope(`id:${candidate.worktreeId}`)
      const resolved = scope.folderWorkspace
        ? this.folderWorkspaceToResolvedWorktree(scope.folderWorkspace)
        : await this.resolveGitWorktreeSelector(`id:${scope.id}`)
      return { scope, resolved }
    },
    refreshInventory: (worktrees, connectionId) =>
      this.refreshPtyWorktreeRecordsWithControllerInventory(
        worktrees,
        null,
        undefined,
        connectionId,
        false,
        { includeForegroundProcessEvidence: false, refreshForegroundAgents: false }
      ),
    runMutation: (worktreeId, operation) => this.terminalLeases.run(worktreeId, operation),
    getActivation: (worktreeId) => this.legacyWorkerAdoption.activationOf(worktreeId),
    hasExactPersistedSurface: (candidate) =>
      this.hasExactPersistedTerminalSurfaceIdentity(candidate),
    hasExactSurface: (candidate) => this.hasExactTerminalSurfaceIdentity(candidate),
    adopt: (candidate, workspace, inventory, activation) =>
      this.legacyWorkerAdoption.adopt(candidate, workspace, inventory, activation),
    getRendererEpoch: () => this.rendererGraphEpoch,
    reveal: (candidate) => this.legacyWorkerAdoption.reveal(candidate),
    onPtyExit: (candidate) => this.onPtyExit(candidate.ptyId, 0, candidate.incarnationId),
    persist: (resolutions) => this.legacyWorkerRecoveryPersistence.persist(resolutions),
    rollback: (candidate) => this.legacyWorkerRollback.rollback(candidate),
    reconcileMissing: (candidate) =>
      this.legacyWorkerRecoveryPersistence.reconcileMissing(candidate, this.lostWorkerReport),
    holdForRestartResume: (candidate) => this.holdLostWorkerForRestartResume(candidate),
    isResuming: (dispatchId) => this.terminalWorkerRestartResume.isHeld(dispatchId),
    notifyResolution: (candidate, resolution) =>
      this.notifier?.resolveLegacyWorkerTerminalRecovery?.(candidate.paneKey, resolution),
    canRecoverPersistentLocalPtys: () => this.canRecoverPersistentLocalPtysFn(),
    isTerminalProvenAbsent: (candidate) => this.leafPtyAbsence.isProvenAbsent(candidate.ptyId),
    hasRequestedReleases: () =>
      (this.getExistingOrchestrationDb()?.terminalListing.listWorkerTerminalReleaseBacklog(1)
        .length ?? 0) > 0,
    reconcileRequestedReleases: async () => {
      const [{ reconcileRequestedWorkerTerminalReleases }, { sweepStoppedWorkerTerminals }] =
        await Promise.all([
          import('../orchestration/terminal-authority/release/worker-terminal-release-reconciliation'),
          import('../orchestration/terminal-authority/release/stopped-worker-terminal-release')
        ])
      await reconcileRequestedWorkerTerminalReleases(this)
      await sweepStoppedWorkerTerminals(this, () => this.legacyWorkerRecovery.isStopped())
    },
    reconcile: (options) => this.reconcileLegacyWorkerTerminals(options),
    updateRetry: (plan, deferredDispatchIds, options) =>
      this.updateLegacyWorkerTerminalRecoveryRetry(plan, deferredDispatchIds, options)
  })

  protected restoredOrchestrationAuthorityByPtyId = new Map<
    string,
    CompatibilityAuthority.RestoredOrchestrationAuthorityReceipt
  >()

  protected readonly ptyControllerListings = new PtyControllerListings(() => this.ptyController)

  protected readonly accounts = new RuntimeAccountController((change) =>
    this.onClaudeAccountSelected(change)
  )

  protected abstract onClaudeAccountSelected(
    ...change: Parameters<ClaudeAccountSelectedHandler>
  ): ReturnType<ClaudeAccountSelectedHandler>

  protected readonly mobileSpeechOwners = createLazyMobileSpeechOwners(() => this.store)

  protected readonly projectGroups = new RuntimeProjectGroupController({
    finishFolderCreation: (...args) => this.finishGroupFolderCreation(...args),
    getStore: () => this.store,
    resolveRepo: (...args) => this.managedWorktreeQueries.resolveRepoForConnection(...args),
    notifyReposChanged: () => this.notifyReposChanged(),
    resolveFolderConnectionId: (workspace) => this.workspaceSelection.folderConnectionId(workspace),
    acquireFileWatcherRemoval: (...args) => this.acquireFileWatcherRemoval(...args),
    teardownFolderWorkspacePtys: (...target) =>
      teardownFolderWorkspacePtys(
        {
          runtime: this,
          getLocalProvider: () => this.getLocalProvider(),
          onPtyStopped: this.onPtyStopped
        },
        ...target
      ),
    cleanupRemovedFolderWorkspaceState: async (worktreeId) => {
      await (this.store && this.removeWorktreeMetadataAndHistory(this.store, worktreeId))
      this.dropAgentStatusForRemovedWorktreeFn?.(worktreeId, ALL_EXECUTION_HOSTS_SCOPE)
    },
    emitWorktreeLifecycle: (event) => this.worktreeLifecycleEvents.emit(event),
    isBotGroupHome: async (id) =>
      (await import('../../bots/groups/bot-group-runtime')).isBotGroupHomeFolderWorkspace(this, id)
  })

  readonly repositories = new RuntimeRepositoryCommands({
    getStore: () => this.store,
    resolveRepo: (selector) => this.resolveRepoSelector(selector),
    invalidateResolvedWorktrees: () => this.invalidateResolvedWorktreeCache(),
    invalidateWorktreeScan: (repoId) => this.invalidateWorktreeScanCacheForRepo(repoId),
    notifyReposChanged: () => this.notifyReposChanged(),
    selectRepos: (selector) => this.workspaceSelectors.selectRepos(selector),
    countLiveTerminalsForRepo: (repo) =>
      countRepoTerminalsNotKnownExited(repo, this.ptysById.values(), (ptyId) =>
        this.isPtyKnownExited(ptyId)
      ),
    forgetTerminalTopology: (repoId) => this.terminalTopologyRevisionByRepoId.delete(repoId),
    stopProjectTerminals: (repo, options) => this.stopTerminalsForProject(repo, options),
    notifyWorktreesChanged: (repoId, options) => this.notifyWorktreesChanged(repoId, options)
  })

  protected readonly workspaceSessions = new RuntimeWorkspaceSessionController({
    getStore: () => this.store,
    hasRuntimeOwnedPtyCandidate: (...args) =>
      this.workspaceSessionWorktreeHasRuntimeOwnedPtyCandidate(...args),
    collectRecentExpiredSshLeaseTabIdsByWorktree: () =>
      this.collectRecentExpiredSshLeaseTabIdsByWorktree(),
    getCachedWorktrees: () => this.resolvedWorktrees.peek()?.worktrees ?? null
  })

  protected readonly aiVault = new LazyRuntimeAiVaultCommands(
    () => this.prepareAiVaultSessionResumeFn
  )

  protected readonly claudeAgentTeams = new ClaudeAgentTeamsService()

  getNativeChatLaunchDraftResolutionClientEventSnapshot =
    this.nativeChatDraftResolutions.snapshot.bind(this.nativeChatDraftResolutions)

  protected emitClientEvent = this.clientEvents.emit.bind(this.clientEvents)

  /** Whether a client taking these tab lists hears an event. */
  clientEventHeard = this.clientEvents.hears.bind(this.clientEvents)
}
