import { RuntimeAgentStatusSources } from './runtime-agent-status-sources'
import type { WorkspaceSessionPartitionId } from '../../../shared/workspace-session/teammate-homes-session-partition'
import type { ClaudeAccountSelectedHandler } from '../../../shared/agent-accounts/managed-account-types'

import type * as Calls from './runtime-host-service-calls'
import type { RuntimeConstructionBindings as HostBindings } from './runtime-construction-dependencies'

import type { LegacyWorkerRecoveryCandidate } from '../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'

import type { LegacyWorkerTerminalRecoveryPlan } from '../orchestration/terminal-authority/release/orchestration-legacy-worker-terminal-recovery'

import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { ResolvedWorktree } from '../workspaces/catalog/runtime-worktree-path-identity'
import {
  confirmRunTerminalShellAlone,
  readRunTerminalClientUse
} from '../terminal/lifecycle/run-terminal-client-use'
import { ALL_EXECUTION_HOSTS_SCOPE } from '../../../shared/execution-host/execution-host'
import { RuntimePreservedBranchCleanup } from '../repositories/runtime-preserved-branch-cleanup'
import type { AgentSessionCreateOperation } from '../session-construction/agent-session/agent-session-create-operation'
import type * as CompatibilityAuthority from '../orchestration/terminal-authority/orchestration-compatibility-authority'

import type { AgentStatus } from '../../../shared/agent-status/title/agent-title-core'
import { RuntimeLegacyWorkerTerminalRecoveryPersistence } from '../orchestration/terminal-authority/runtime-legacy-worker-terminal-recovery-persistence'
import { RuntimeLegacyWorkerTerminalRecoveryController } from '../orchestration/terminal-authority/runtime-legacy-worker-terminal-recovery-controller'

import { RuntimeAccountController } from '../agent-session/environment/runtime-account-controller'
import { createLazyMobileSpeechOwners } from '../speech/lazy-mobile-speech-owners'
import { RuntimeProjectHostSetupController } from '../repositories/runtime-project-host-setup-controller'
import { RuntimeProjectGroupController } from '../repositories/runtime-project-group-controller'
import { RuntimeWorkspaceSessionController } from '../workspaces/session-hosts/runtime-workspace-session-controller'
import { ClaudeAgentTeamsService } from '../terminal/agent-teams/claude-agent-teams-service'
import * as Lazy from './lazy-runtime-host-controllers'
import { teardownFolderWorkspacePtys } from '../workspaces/removal/folder-workspace-pty-teardown'
import { countRepoTerminalsNotKnownExited } from '../workspaces/removal/project-removal-impact'

export abstract class OrcaRuntimeWithPreservedBranchCleanup extends RuntimeAgentStatusSources {
  protected abstract finishGroupFolderCreation: Calls.FinishGroupFolderCreation
  declare acquireFileWatcherRemoval: Calls.AcquireFileWatcherRemoval
  protected abstract tryGetWorkspaceSessionHostIdForWorktree(
    worktreeId: string
  ): WorkspaceSessionPartitionId | null
  protected abstract getLegacyWorkerRecoveryActivation(
    ...args: Calls.GetLegacyWorkerRecoveryActivationArgs
  ): Calls.GetLegacyWorkerRecoveryActivationResult
  protected abstract hasExactPersistedTerminalSurfaceIdentity(
    ...args: Calls.HasExactPersistedTerminalSurfaceIdentityArgs
  ): Calls.HasExactPersistedTerminalSurfaceIdentityResult
  protected abstract hasExactTerminalSurfaceIdentity(
    ...args: Calls.HasExactTerminalSurfaceIdentityArgs
  ): Calls.HasExactTerminalSurfaceIdentityResult
  protected abstract adoptLegacyWorkerTerminal(
    ...args: Calls.AdoptLegacyWorkerTerminalArgs
  ): Calls.AdoptLegacyWorkerTerminalResult
  protected abstract revealLegacyWorkerTerminal(
    candidate: LegacyWorkerRecoveryCandidate
  ): Promise<boolean | null>
  abstract onPtyExit(...args: Calls.OnPtyExitArgs): Calls.OnPtyExitResult
  protected abstract rollbackLegacyWorkerTerminalSurface(
    candidate: LegacyWorkerTerminalRecoveryPlan['candidates'][number]
  ): void
  abstract reconcileLegacyWorkerTerminals(
    ...args: Calls.ReconcileLegacyWorkerTerminalsArgs
  ): Calls.ReconcileLegacyWorkerTerminalsResult
  protected abstract updateLegacyWorkerTerminalRecoveryRetry(
    ...args: Calls.UpdateLegacyWorkerTerminalRecoveryRetryArgs
  ): Calls.UpdateLegacyWorkerTerminalRecoveryRetryResult
  protected abstract resolveFolderWorkspaceConnectionId(workspace: FolderWorkspace): string | null

  protected abstract runWorktreeTerminalMutation<T>(
    worktreeId: string,
    operation: () => Promise<T>
  ): Promise<T>
  protected abstract folderWorkspaceToResolvedWorktree(
    folderWorkspace: FolderWorkspace
  ): ResolvedWorktree

  readonly preservedBranchCleanup = new RuntimePreservedBranchCleanup(() =>
    this.store ? this.requireStore() : null
  )

  protected readonly getLocalProviderFn!: HostBindings['getLocalProvider'] | null

  readonly onPtyStopped!: HostBindings['onPtyStopped'] | null

  protected readonly onTerminalAgentStatus!: HostBindings['onTerminalAgentStatus'] | null

  protected readonly onTerminalProgramStatusFacet!:
    | HostBindings['onTerminalProgramStatusFacet']
    | null

  protected readonly onTerminalSideEffects!: HostBindings['onTerminalSideEffects'] | null

  protected readonly onClaudeTerminalEvidence!: HostBindings['onClaudeTerminalEvidence'] | null

  protected terminalSideEffectLocalConsumerAvailable = false

  protected terminalSideEffectConsumerAvailable = false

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

  protected readonly agentSessionCreateOperations = new Map<string, AgentSessionCreateOperation>()

  protected readonly agentPromptLifecycleByPtyId = new Map<
    string,
    { status: AgentStatus | null; workingSequence: number; updatedAt: number }
  >()

  protected readonly agentPromptPermissionSequenceByPtyId = new Map<string, number>()

  protected readonly agentPromptExplicitStatusFloorByPtyId = new Map<string, number>()

  protected readonly orchestrationCompatibilitySshAttachments = new Map<
    string,
    CompatibilityAuthority.OrchestrationCompatibilitySshAttachmentAuthority
  >()

  protected sshRelayRecoveryGenerationByTargetId = new Map<string, number>()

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
    runMutation: (worktreeId, operation) => this.runWorktreeTerminalMutation(worktreeId, operation),
    getActivation: (worktreeId) => this.getLegacyWorkerRecoveryActivation(worktreeId),
    hasExactPersistedSurface: (candidate) =>
      this.hasExactPersistedTerminalSurfaceIdentity(candidate),
    hasExactSurface: (candidate) => this.hasExactTerminalSurfaceIdentity(candidate),
    adopt: (candidate, workspace, inventory, activation) =>
      this.adoptLegacyWorkerTerminal(candidate, workspace, inventory, activation),
    getRendererEpoch: () => this.rendererGraphEpoch,
    reveal: (candidate) => this.revealLegacyWorkerTerminal(candidate),
    onPtyExit: (candidate) => this.onPtyExit(candidate.ptyId, 0, candidate.incarnationId),
    persist: (resolutions) => this.legacyWorkerRecoveryPersistence.persist(resolutions),
    rollback: (candidate) => this.rollbackLegacyWorkerTerminalSurface(candidate),
    reconcileMissing: (candidate) =>
      this.legacyWorkerRecoveryPersistence.reconcileMissing(candidate, this.lostWorkerReport),
    holdForRestartResume: (candidate) => this.holdLostWorkerForRestartResume(candidate),
    isResuming: (dispatchId) => this.terminalWorkerRestartResume.isHeld(dispatchId),
    notifyResolution: (candidate, resolution) =>
      this.notifier?.resolveLegacyWorkerTerminalRecovery?.(candidate.paneKey, resolution),
    canRecoverPersistentLocalPtys: () => this.canRecoverPersistentLocalPtysFn(),
    isTerminalProvenAbsent: (candidate) => this.isLeafPtyProvenAbsent(candidate.ptyId),
    hasRequestedReleases: () =>
      (this.getExistingOrchestrationDb()?.listWorkerTerminalReleaseBacklog(1).length ?? 0) > 0,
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

  protected ptyControllerInventorySequence = 0

  protected ptyControllerAggregateInventoryGeneration = 0

  protected ptyControllerInventoryGenerationByProvider = new Map<string, number>()

  protected readonly accounts = new RuntimeAccountController((change) =>
    this.onClaudeAccountSelected(change)
  )

  protected abstract onClaudeAccountSelected(
    ...change: Parameters<ClaudeAccountSelectedHandler>
  ): ReturnType<ClaudeAccountSelectedHandler>

  protected readonly mobileSpeechOwners = createLazyMobileSpeechOwners(() => this.store)

  protected readonly projectHostSetups = new RuntimeProjectHostSetupController({
    getStore: () => this.store,
    listRepos: () => this.listRepos(),
    addRepo: (path, kind, hostId) =>
      this.repositoryRegistrations.add(path, kind, hostId, undefined, {
        preserveExistingKind: true
      }),
    cloneRepo: (args) =>
      this.repositoryClones.clone(args.url, args.destination, args.hostId, args.folderName),
    resolveRepositoryMetadata: (repo) => this.repositoryForkBackfill.resolve(repo),
    enqueueRepositoryMetadata: (repos) => void this.repositoryForkBackfill.enqueue(repos),
    invalidateResolvedWorktrees: () => this.invalidateResolvedWorktreeCache(),
    invalidateWorktreeScan: (repoId) => this.invalidateWorktreeScanCacheForRepo(repoId),
    prepareProjectRelocationChats: () => this.assertAgentSessionStoreWritable('relocate project'),
    notifyWorktreeFolderRenamed: this.notifyWorktreeFolderRenamed.bind(this),
    notifyReposChanged: () => this.notifyReposChanged(),
    countLiveTerminalsForRepo: (repo) =>
      countRepoTerminalsNotKnownExited(repo, this.ptysById.values(), (ptyId) =>
        this.isPtyKnownExited(ptyId)
      )
  })

  protected readonly projectGroups = new RuntimeProjectGroupController({
    finishFolderCreation: (...args) => this.finishGroupFolderCreation(...args),
    getStore: () => this.store,
    resolveRepo: (...args) => this.managedWorktreeQueries.resolveRepoForConnection(...args),
    notifyReposChanged: () => this.notifyReposChanged(),
    resolveFolderConnectionId: (workspace) => this.resolveFolderWorkspaceConnectionId(workspace),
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
      (await import('../../bots/bot-group-runtime')).isBotGroupHomeFolderWorkspace(this, id)
  })

  private readonly repositoryCatalogDeps = {
    getStore: () => this.store,
    invalidateResolvedWorktrees: () => this.invalidateResolvedWorktreeCache(),
    invalidateWorktreeScan: (repoId: string) => this.invalidateWorktreeScanCacheForRepo(repoId),
    notifyReposChanged: () => this.notifyReposChanged()
  }

  protected readonly nestedRepoImport = new Lazy.LazyRuntimeNestedRepoImport(
    this.repositoryCatalogDeps
  )
  protected readonly repositoryRegistrations = new Lazy.LazyRuntimeRepositoryRegistrationController(
    this.repositoryCatalogDeps
  )
  protected readonly repositoryClones = new Lazy.LazyRuntimeRepositoryCloneController(
    this.repositoryCatalogDeps
  )

  protected readonly repositorySettings = new Lazy.LazyRuntimeRepositorySettingsController({
    ...this.repositoryCatalogDeps,
    resolveRepo: (selector) => this.resolveRepoSelector(selector),
    forgetTerminalTopology: (repoId) => this.terminalTopologyRevisionByRepoId.delete(repoId),
    stopProjectTerminals: (repo, options) => this.stopTerminalsForProject(repo, options),
    notifyWorktreesChanged: (repoId, options) => this.notifyWorktreesChanged(repoId, options)
  })

  protected readonly repositorySparsePresets = new Lazy.LazyRuntimeRepositorySparsePresets({
    getStore: () => this.store,
    resolveRepo: (selector) => this.resolveRepoSelector(selector)
  })

  protected readonly repositoryRefQueries = new Lazy.LazyRuntimeRepositoryRefQueries({
    resolveRepo: (selector) => this.resolveRepoSelector(selector)
  })

  protected readonly serverEnvironment = new Lazy.LazyRuntimeServerEnvironmentCommands()

  readonly repositoryForkBackfill = new Lazy.LazyRuntimeRepositoryForkBackfill(
    () => this.store,
    () => this.notifyReposChanged()
  )

  protected readonly workspaceSessions = new RuntimeWorkspaceSessionController({
    getStore: () => this.store,
    hasRuntimeOwnedPtyCandidate: (...args) =>
      this.workspaceSessionWorktreeHasRuntimeOwnedPtyCandidate(...args),
    collectRecentExpiredSshLeaseTabIdsByWorktree: () =>
      this.collectRecentExpiredSshLeaseTabIdsByWorktree(),
    getCachedWorktrees: () => this.resolvedWorktrees.peek()?.worktrees ?? null
  })

  protected readonly aiVault = new Lazy.LazyRuntimeAiVaultCommands(
    () => this.prepareAiVaultSessionResumeFn
  )

  protected readonly claudeAgentTeams = new ClaudeAgentTeamsService()

  getNativeChatLaunchDraftResolutionClientEventSnapshot =
    this.nativeChatDraftResolutions.snapshot.bind(this.nativeChatDraftResolutions)

  protected emitClientEvent = this.clientEvents.emit.bind(this.clientEvents)

  /** Whether a client taking these tab lists hears an event. */
  clientEventHeard = this.clientEvents.hears.bind(this.clientEvents)
}
