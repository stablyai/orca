import type {
  RemoveManagedWorktreeOptions,
  RuntimeWorktreeRemovalTarget
} from './catalog/runtime-worktree-selection'
import {
  resolveRuntimeWorktreeRemovalTarget,
  type ResolveWorktreeRemovalTargetOptions
} from './removal/runtime-worktree-removal-target'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { splitWorktreeId, worktreeIdsEqual } from '../../../shared/worktree/id'
import { hasWorktreeRemovalRepoOwnerOnOtherHost } from '../../workspaces/removal/worktree-removal-repo-owner'
import {
  dropRemovedWorktreeProcessState,
  pruneRemovedWorktreeSnapshots
} from '../../workspaces/removal/worktree-removal-process-cleanup'
import { ptyFiledIn } from '../terminal/records/runtime-terminal-state-records'
import { forgetFailedAgentLaunches } from '../../agent-launch/agent-launch-pane-attachment'
import { closeClientHostedBrowserPagesForWorktree } from './removal/worktree-browser-client-page-close'
import { teardownStops } from './removal/owned-session-teardown-policy'
import { deleteRemovedOwnerBrowserProfile } from '../browser-host/profiles/managed-browser-profile-removal'
import type {
  ForceDeleteWorktreeBranchResult,
  RemoveWorktreeResult
} from '../../../shared/worktree/create-types'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { invalidateAuthorizedRootsCacheForRepo } from '../../ipc/worktrees/removal/registered-worktree-roots-scoped-invalidation'
import { dropOrcaCreatedAgentTrustForRemovedWorktree } from './removal/worktree-removal-agent-trust-cleanup'
import {
  readWorktreeMetaForHost,
  removeWorktreeMetaRow
} from '../../persistence/host-qualified-worktree-meta'
import { RuntimeWorkspaceMetadata } from './workspace-metadata'
import { ManagedWorktreeRemoval } from './removal/managed-worktree-removal'
import { RuntimeNestedWorktreeRemoval } from './removal/runtime-nested-worktree-removal'
import { InterruptedWorktreeRemovals } from './removal/interrupted-worktree-removals'
import { readUnattendedSetupTrustContext } from '../../workspace-hooks/effective-hook-config'
import {
  RuntimeWorkspaceArchive,
  type ArchiveManagedWorktreeOptions,
  type ArchiveManagedWorktreeResult,
  type RestoreArchivedWorktreeOptions,
  type RestoreArchivedWorktreeResult
} from './archive/runtime-workspace-archive'

export abstract class OrcaRuntimeWithResolveWorktreeRemovalTarget extends RuntimeWorkspaceMetadata {
  private readonly workspaceArchive = new RuntimeWorkspaceArchive({
    requireStore: () => this.requireStore(),
    resolveRemovalTarget: (selector, hostId) => this.resolveWorktreeRemovalTarget(selector, hostId),
    removeManagedWorktree: (selector, options) => this.removeManagedWorktree(selector, options),
    getLocalGitExecutionOptionArgs: (repo) => this.getLocalGitExecutionOptionArgs(repo),
    readSetupTrust: () => readUnattendedSetupTrustContext(this),
    invalidateScan: (repoId) => {
      this.invalidateResolvedWorktreeCache()
      this.invalidateWorktreeScanCacheForRepo(repoId)
    },
    notifyWorktreesChanged: (repoId) => this.notifyWorktreesChanged(repoId),
    showManagedWorktree: (selector, hostId) => this.showManagedWorktree(selector, hostId),
    emitWorktreeLifecycle: (event) => this.emitWorktreeLifecycle(event)
  })

  private readonly nestedWorktreeRemoval = new RuntimeNestedWorktreeRemoval({
    getStore: () => this.store,
    requireStore: () => this.requireStore(),
    getPtys: () => this.ptysById,
    getTerminalHandles: (ptyId) => this.getExistingTerminalHandlesForPtyId(ptyId),
    getHandleRecords: () => this.handles,
    getOrchestrationDb: () => this.getExistingOrchestrationDb(),
    resolveRemovalTarget: (...args) => this.resolveWorktreeRemovalTarget(...args),
    removeManagedWorktree: (selector, options) => this.removeManagedWorktree(selector, options)
  })

  private readonly interruptedRemovals = new InterruptedWorktreeRemovals({
    getStore: () => this.store,
    endUnsharedTeammateWorkspaces: (opts) => this.teammateWorkspaceEnding.endUnshared(opts),
    stopPtys: (worktreeId, options) => this.removalPtys.stop(worktreeId, options),
    getJobPorts: () => ({
      acquireWatcherRemoval: this.acquireFileWatcherRemoval,
      closeWatchers: (path) => this.closeFileWatchersForRemoval(path),
      preservedBranchCleanup: this.preservedBranchCleanup
    }),
    purge: (...args) => this.purgeRemovedWorktree(...args),
    emitWorktreeLifecycle: (event) => this.emitWorktreeLifecycle(event),
    publish: (repoId) => this.publishWorktreeRemovalChange(repoId)
  })

  private readonly managedRemoval = new ManagedWorktreeRemoval(
    {
      requireStore: () => this.requireStore(),
      resolveTarget: (...args) => this.resolveWorktreeRemovalTarget(...args),
      assertNoLiveChildWorker: (...args) => this.assertNoLiveChildWorker(...args),
      purge: (...args) => this.purgeRemovedWorktree(...args),
      ptyStopFor: (...args) => this.removalPtys.stopFor(...args),
      registrations: this,
      fileWatchers: {
        acquireRemoval: (...args) => this.acquireFileWatcherRemoval(...args),
        closeForRemoval: (path) => this.closeFileWatchersForRemoval(path)
      },
      changes: {
        emitLifecycle: (event) => this.emitWorktreeLifecycle(event),
        notifyWorktrees: (repoId) => this.notifyWorktreesChanged(repoId),
        publishRemoval: (repoId) => this.publishWorktreeRemovalChange(repoId)
      }
    },
    this.preservedBranchCleanup,
    this.interruptedRemovals
  )

  protected abstract notifyMobileSessionTabsRemoved(worktreeId: string): void

  removeManagedWorktree(
    worktreeSelector: string,
    options?: RemoveManagedWorktreeOptions
  ): Promise<RemoveWorktreeResult & { warning?: string }> {
    return this.managedRemoval.remove(worktreeSelector, options)
  }

  archiveManagedWorktree(
    worktreeSelector: string,
    options?: ArchiveManagedWorktreeOptions
  ): Promise<ArchiveManagedWorktreeResult> {
    return this.workspaceArchive.archive(worktreeSelector, options)
  }

  restoreArchivedWorktree(
    worktreeSelector: string,
    options?: RestoreArchivedWorktreeOptions
  ): Promise<RestoreArchivedWorktreeResult> {
    return this.workspaceArchive.restore(worktreeSelector, options)
  }

  assertNoLiveChildWorker(targetIds: string | readonly string[], hostId?: ExecutionHostId): void {
    this.nestedWorktreeRemoval.assertNoLiveChildWorker(targetIds, hostId)
  }

  previewNestedManagedWorktreeRemoval(worktreeSelector: string, hostId?: string) {
    return this.nestedWorktreeRemoval.preview(worktreeSelector, hostId)
  }

  removeManagedWorktreeWithNested(
    ...args: Parameters<RuntimeNestedWorktreeRemoval['remove']>
  ): Promise<RemoveWorktreeResult & { warning?: string }> {
    return this.nestedWorktreeRemoval.remove(...args)
  }

  finishInterruptedWorktreeRemovals(): void {
    this.interruptedRemovals.finishAll()
  }

  async resolveWorktreeRemovalTarget(
    worktreeSelector: string,
    requiredHostId?: ExecutionHostId,
    options?: ResolveWorktreeRemovalTargetOptions
  ): Promise<RuntimeWorktreeRemovalTarget> {
    return resolveRuntimeWorktreeRemovalTarget({
      selector: worktreeSelector,
      store: this.store,
      rowDeps: () => this.worktreeCatalog.rowDeps(),
      validateSelector: (value) => this.getValidatedExplicitWorktreeIdSelector(value),
      matchWorktree: (value, rows, hostId) =>
        this.workspaceSelectors.matchWorktree(value, rows, undefined, hostId),
      resolveWorktree: (selector, hostId) => this.resolveGitWorktreeSelector(selector, hostId),
      requiredHostId,
      skipCheckoutGuard: options?.skipCheckoutGuard
    })
  }

  // Host state every removal path drops once Git has let go of the checkout; an archived row keeps its metadata.
  // Resolves after the pretrust deletion so a removal ack cannot precede it.
  protected async purgeRemovedWorktree(
    store: RuntimeStore,
    worktreeId: string,
    repoId: string,
    removalHostId?: ExecutionHostId
  ): Promise<void> {
    this.clearOptimisticReconcileToken(worktreeId)
    const archived = Boolean(
      (removalHostId
        ? readWorktreeMetaForHost(store, worktreeId, removalHostId)
        : store.getWorktreeMeta(worktreeId)
      )?.archivedCheckout
    )
    // Only checkout-deleting paths purge here, so the directory itself is gone.
    const metadataAndHistory = this.removeWorktreeMetadataAndHistory(
      store,
      worktreeId,
      removalHostId,
      { dropAgentTrust: true, keepArchivedMeta: archived }
    )
    this.invalidateResolvedWorktreeCache()
    this.invalidateWorktreeScanCacheForRepo(repoId)
    invalidateAuthorizedRootsCacheForRepo(store, repoId)
    await metadataAndHistory
  }

  async removeWorktreeMetadataAndHistory(
    store: RuntimeStore,
    worktreeId: string,
    hostId?: ExecutionHostId,
    // Why: folder sessions and forgotten orphans keep the directory on disk for siblings.
    options: {
      dropAgentTrust?: boolean
      keepArchivedMeta?: boolean
      snapshotPruneBatchId?: string
    } = {}
  ): Promise<void> {
    // Purge history/caches before path-derived ids can name a recreated workspace.
    const persistedHostId = store.getWorktreeMeta(worktreeId)?.hostId
    const repoId = splitWorktreeId(worktreeId)?.repoId
    const worktreeOwnedByOtherHost = Boolean(
      hostId && persistedHostId && persistedHostId !== hostId
    )
    const preservesSameIdOwner =
      worktreeOwnedByOtherHost ||
      Boolean(hostId && repoId && hasWorktreeRemovalRepoOwnerOnOtherHost(store, repoId, hostId))
    const acceptedRendererSnapshot = this.acceptedRendererMobileSnapshotByWorktree.get(worktreeId)
    const storedSnapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (!options.keepArchivedMeta) {
      removeWorktreeMetaRow(store, worktreeId, hostId)
    }
    // Retire only this host's panes even when a same-id owner survives.
    this.dropAgentStatusForRemovedWorktreeFn?.(worktreeId, hostId ?? persistedHostId)
    // Why: path-derived ids are reused; a stale pretrust entry would pre-trust the next occupant.
    // Trust is keyed by this path in local files, so another host's repo copy doesn't keep it.
    const pretrustDrop =
      options.dropAgentTrust && !worktreeOwnedByOtherHost
        ? dropOrcaCreatedAgentTrustForRemovedWorktree(worktreeId)
        : undefined
    if (!preservesSameIdOwner) {
      // Do not rescue surviving paired PTYs into a recreated occupant of the same path-derived id.
      for (const ptyId of this.pairedRendererTerminals.ptyIds) {
        const ptyWorktreeId = this.ptysById.get(ptyId)?.worktreeId
        if (ptyWorktreeId && worktreeIdsEqual(ptyWorktreeId, worktreeId)) {
          this.pairedRendererTerminals.setOwned(ptyId, false)
        }
      }
      const removedPublicationEpoch =
        acceptedRendererSnapshot?.publicationEpoch ??
        storedSnapshot?.publicationEpoch ??
        this.graphAuthority.rendererGeneration ??
        undefined
      this.removedMobileSessionWorktreeIds.set(
        worktreeId,
        removedPublicationEpoch ? { removedPublicationEpoch } : {}
      )
      this.mobileSessionTabsByWorktree.delete(worktreeId)
      this.mobileSessionTabsAgentStatusHeartbeat.removeWorktree(worktreeId)
      this.acceptedRendererMobileSnapshotByWorktree.delete(worktreeId)
      this.sessionTabsPublication.cancelScheduled(worktreeId)
      this.notifyMobileSessionTabsRemoved(worktreeId)
      dropRemovedWorktreeProcessState(worktreeId)
      this.releaseRemovedWorktreeHostSessions(worktreeId, 'worktree-removal')
    }
    // Awaited last so the in-memory invalidations above stay synchronous.
    await pretrustDrop
    const snapshotDirectory = store.getProfileStorageDirectory?.()
    if (snapshotDirectory) {
      pruneRemovedWorktreeSnapshots(
        snapshotDirectory,
        worktreeId,
        hostId,
        options.snapshotPruneBatchId
      )
    }
  }

  // All removal paths stop PTYs/chats first; release headless windows that would outlive the workspace.
  releaseRemovedWorktreeHostSessions(
    worktreeId: string,
    entryPoint: 'worktree-removal' | 'folder-removal' | 'project-removal'
  ): void {
    for (const pty of this.ptysById.values()) {
      if (!pty.connected && ptyFiledIn(pty.worktreeId, worktreeId, 'every')) {
        pty.endedOutput = null
      }
    }
    if (teardownStops(entryPoint, 'launch')) {
      forgetFailedAgentLaunches(worktreeId, null)
    }
    if (teardownStops(entryPoint, 'emulator')) {
      void this.edgeCommands.releaseRemovedWorkspaceEmulator(worktreeId).catch((error) => {
        console.warn('[emulator] Could not release the removed workspace session:', error)
      })
    }
    if (!teardownStops(entryPoint, 'host-browser')) {
      return
    }
    const backend = this.offscreenBrowserBackend
    for (const tab of backend ? (this.agentBrowserBridge?.tabList?.(worktreeId).tabs ?? []) : []) {
      void backend?.closeTab(tab.browserPageId).catch(() => {})
    }
    closeClientHostedBrowserPagesForWorktree(this, worktreeId)
    deleteRemovedOwnerBrowserProfile({ kind: 'worktree', id: worktreeId })
  }

  async forceDeletePreservedBranch(
    worktreeSelector: string,
    branchName: string,
    expectedHead: string,
    hostId?: string,
    cleanupId?: string
  ): Promise<ForceDeleteWorktreeBranchResult> {
    return this.preservedBranchCleanup.forceDelete(
      worktreeSelector,
      branchName,
      expectedHead,
      hostId,
      cleanupId
    )
  }
}
