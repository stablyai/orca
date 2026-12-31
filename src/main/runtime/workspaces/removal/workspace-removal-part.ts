import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { splitWorktreeId, worktreeIdsEqual } from '#shared/worktree/id'
import { invalidateAuthorizedRootsCacheForRepo } from '../../../workspaces/authorized-roots/registered-worktree-roots-scoped-invalidation'
import {
  readWorktreeMetaForHost,
  removeWorktreeMetaRow
} from '../../../persistence/host-qualified-worktree-meta'
import {
  dropRemovedWorktreeProcessState,
  pruneRemovedWorktreeSnapshots
} from '../../../workspaces/removal/worktree-removal-process-cleanup'
import { worktreesNotProvenRemoved } from '../../../workspaces/removal/unlisted-worktree-proof'
import {
  forgetRemovedProjectRecord,
  listRemovedProjectIds
} from '../../../workspaces/removal/worktree-removal-table'
import { isProjectBeingRemoved } from '../../repositories/removed-project-ledger'
import { hasWorktreeRemovalRepoOwnerOnOtherHost } from '../../../workspaces/removal/worktree-removal-repo-owner'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { RuntimePreservedBranchCleanup } from '../../repositories/runtime-preserved-branch-cleanup'
import { TeammateWorkspaceEnding } from '../../session-tabs/person/teammate-workspace-frame'
import { InterruptedWorktreeRemovals } from './interrupted-worktree-removals'
import { ManagedWorktreeRemoval } from './managed-worktree-removal'
import { stopMissingWorktreeTerminals } from './missing-worktree-terminal-reconciliation'
import {
  isLocalWorktreeProvenRemoved,
  localWorktreesProvenRemoved
} from './removed-local-worktree-proof'
import { UnknownWorkspaceTerminals } from './unknown-workspace-terminals'
import { RuntimeNestedWorktreeRemoval } from './runtime-nested-worktree-removal'
import type { WorkspaceRemoval, WorkspaceRemovalDeps } from './workspace-removal-contract'
import { dropOrcaCreatedAgentTrustForRemovedWorktree } from './worktree-removal-agent-trust-cleanup'

export class WorkspaceRemovalPart implements WorkspaceRemoval {
  readonly teammateWorkspaceEnding = new TeammateWorkspaceEnding({
    getStore: () => this.deps.host.store,
    getPtys: () => this.deps.records.ptysById,
    getPtyController: () => this.deps.ptyHost.ptyController,
    getListedWorkspaces: () => this.deps.tabs.mobileSessionTabsByWorktree.keys(),
    removeWorkspace: (store, key) => this.removeWorktreeMetadataAndHistory(store, key)
  })

  readonly preservedBranchCleanup = new RuntimePreservedBranchCleanup(() =>
    this.deps.host.store ? this.deps.host.requireStore() : null
  )

  readonly nestedWorktreeRemoval = new RuntimeNestedWorktreeRemoval({
    getStore: () => this.deps.host.store,
    requireStore: () => this.deps.host.requireStore(),
    getPtys: () => this.deps.records.ptysById,
    getTerminalHandles: (ptyId) => this.deps.records.getExistingTerminalHandlesForPtyId(ptyId),
    getHandleRecords: () => this.deps.records.handles,
    getOrchestrationDb: () => this.deps.orchestration.getExistingOrchestrationDb(),
    resolveRemovalTarget: (...args) => this.deps.workspaces().resolveWorktreeRemovalTarget(...args),
    removeManagedWorktree: (selector, options) =>
      this.deps.workspaces().removeManagedWorktree(selector, options)
  })

  readonly interruptedRemovals = new InterruptedWorktreeRemovals({
    getStore: () => this.deps.host.store,
    endUnsharedTeammateWorkspaces: (opts) => this.teammateWorkspaceEnding.endUnshared(opts),
    stopPtys: (worktreeId, options) => this.deps.stops.removalPtys.stop(worktreeId, options),
    getJobPorts: () => ({
      acquireWatcherRemoval: this.deps.commands.acquireFileWatcherRemoval,
      closeWatchers: (path) => this.deps.commands.closeFileWatchersForRemoval(path),
      preservedBranchCleanup: this.preservedBranchCleanup
    }),
    purge: (...args) => this.purgeRemovedWorktree(...args),
    emitWorktreeLifecycle: (event) => this.deps.events.emitWorktreeLifecycle(event),
    publish: (repoId) => this.publishWorktreeRemovalChange(repoId)
  })

  private readonly unknownWorkspaceTerminals = new UnknownWorkspaceTerminals({
    isProjectRegistered: (repoId) =>
      this.deps.host.store?.getRepos().some(({ id }) => id === repoId) === true,
    isStillLive: ({ ptyId, worktreeId, incarnationId }) => {
      const pty = this.deps.records.ptysById.get(ptyId)
      return (
        pty?.connected === true &&
        pty.worktreeId === worktreeId &&
        pty.incarnationId === incarnationId
      )
    },
    provenRemoved: (repoId, worktreeIds) =>
      localWorktreesProvenRemoved(this.deps.host.requireStore(), repoId, worktreeIds),
    stop: async (ptyId) =>
      (
        await this.stopMissingWorktreePty(
          ptyId,
          async () => (await this.deps.ptyHost.ptyController?.stopAndWait?.(ptyId)) === true
        )
      ).stopped,
    removedProjects: {
      recorded: listRemovedProjectIds,
      isBeingRemoved: isProjectBeingRemoved,
      forget: forgetRemovedProjectRecord
    },
    listLocalProcesses: async () => {
      const answer = await this.deps.ptyHost.ptyController?.listLocalProcessesForExitProof?.()
      return !answer || answer.inProcessOwner ? null : answer.processes
    },
    isLiveAs: (ptyId, incarnationId) => {
      const pty = this.deps.records.ptysById.get(ptyId)
      return pty?.connected === true && (pty.incarnationId ?? undefined) === incarnationId
    }
  })

  readonly managedRemoval: ManagedWorktreeRemoval

  constructor(private readonly deps: WorkspaceRemovalDeps) {
    this.managedRemoval = new ManagedWorktreeRemoval(
      {
        requireStore: () => deps.host.requireStore(),
        resolveTarget: (...args) => deps.workspaces().resolveWorktreeRemovalTarget(...args),
        assertNoLiveChildWorker: (...args) => deps.workspaces().assertNoLiveChildWorker(...args),
        purge: (...args) => this.purgeRemovedWorktree(...args),
        ptyStopFor: (...args) => deps.stops.removalPtys.stopFor(...args),
        registrations: deps.host.service,
        records: this,
        fileWatchers: {
          acquireRemoval: (...args) => deps.commands.acquireFileWatcherRemoval(...args),
          closeForRemoval: (path) => deps.commands.closeFileWatchersForRemoval(path)
        },
        changes: {
          emitLifecycle: (event) => deps.events.emitWorktreeLifecycle(event),
          notifyWorktrees: (repoId) => deps.events.notifyWorktreesChanged(repoId),
          publishRemoval: (repoId) => this.publishWorktreeRemovalChange(repoId)
        }
      },
      this.preservedBranchCleanup,
      this.interruptedRemovals
    )
  }

  /** A background removal started or ended; callers invalidate Git scans separately when Git mutated. */
  publishWorktreeRemovalChange(repoId: string): void {
    this.deps.events.workspaceChanges.publishWorktreeRemovalChange(repoId)
  }

  async isLocalWorktreeProvenRemoved(worktreeId: string): Promise<boolean> {
    const { store } = this.deps.host
    return store !== null && isLocalWorktreeProvenRemoved(store, worktreeId)
  }

  async teardownMissingManagedWorktreeTerminals(
    repoSelector: string,
    knownWorktreeIds: readonly string[],
    connectionId?: string | null
  ): Promise<{ stoppedWorktreeIds: string[] }> {
    const { host, catalog } = this.deps
    const repo = await catalog.resolveRepoSelectorForConnection(repoSelector, connectionId)
    // Stop PTYs against fresh host evidence: cached scans can miss removed Git registrations and strand processes after renderer purge.
    // The resolved list goes too, or a pass right after a removal gives its terminal a tab there.
    catalog.invalidateWorktreeCatalog(repo.id)
    // Reuse the resolved repo; duplicate ids across hosts could make a second id lookup ambiguous and lose the sweep.
    const detected = await catalog.listDetectedWorktreesForResolvedRepo(repo)
    if (!detected.authoritative) {
      return { stoppedWorktreeIds: [] }
    }
    const detectedIds = detected.worktrees.map((worktree) => worktree.id)
    const keptIds = await worktreesNotProvenRemoved(
      repo,
      knownWorktreeIds.filter((id) => !detectedIds.includes(id))
    )
    return await stopMissingWorktreeTerminals(
      repo,
      knownWorktreeIds,
      [...detectedIds, ...keptIds],
      {
        runtime: host.service,
        getLocalProvider: () => host.getLocalProvider(),
        onPtyStopped: host.inputs.onPtyStopped ?? undefined,
        stopPty: (ptyId, stop) => this.stopMissingWorktreePty(ptyId, stop)
      }
    )
  }

  readonly endTerminalsOfRemovedWorkspaces: WorkspaceRemoval['endTerminalsOfRemovedWorkspaces'] = (
    terminals
  ) => this.unknownWorkspaceTerminals.end(terminals)

  // The directory's id can name a recreated workspace next, so nothing kept under it may survive.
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
    const persistedHostId = store.getWorktreeMeta(worktreeId)?.hostId
    const repoId = splitWorktreeId(worktreeId)?.repoId
    const worktreeOwnedByOtherHost = Boolean(
      hostId && persistedHostId && persistedHostId !== hostId
    )
    const preservesSameIdOwner =
      worktreeOwnedByOtherHost ||
      Boolean(hostId && repoId && hasWorktreeRemovalRepoOwnerOnOtherHost(store, repoId, hostId))
    const lastTabList =
      this.deps.tabs.acceptedWindowSnapshots.get(worktreeId) ??
      this.deps.tabs.mobileSessionTabsByWorktree.get(worktreeId)
    if (!options.keepArchivedMeta) {
      removeWorktreeMetaRow(store, worktreeId, hostId)
    }
    // Retire only this host's panes even when a same-id owner survives.
    this.deps.host.inputs.dropAgentStatusForRemovedWorktree?.(worktreeId, hostId ?? persistedHostId)
    // Why: path-derived ids are reused; a stale pretrust entry would pre-trust the next occupant.
    // Trust is keyed by this path in local files, so another host's repo copy doesn't keep it.
    const pretrustDrop =
      options.dropAgentTrust && !worktreeOwnedByOtherHost
        ? dropOrcaCreatedAgentTrustForRemovedWorktree(worktreeId)
        : undefined
    if (!preservesSameIdOwner) {
      this.dropWorkspaceState(worktreeId, lastTabList?.publicationEpoch)
    }
    // Awaited last so the in-memory invalidations above stay synchronous.
    await pretrustDrop
    const snapshotDirectory = store.getProfileStorageDirectory()
    if (snapshotDirectory) {
      pruneRemovedWorktreeSnapshots(
        snapshotDirectory,
        worktreeId,
        hostId,
        options.snapshotPruneBatchId
      )
    }
  }

  // Host state every removal path drops once Git has let go of the checkout; an archived row keeps its metadata.
  // Resolves after the pretrust deletion so a removal ack cannot precede it.
  private async purgeRemovedWorktree(
    store: RuntimeStore,
    worktreeId: string,
    repoId: string,
    removalHostId?: ExecutionHostId
  ): Promise<void> {
    this.deps.workspaces().clearOptimisticReconcileToken(worktreeId)
    const meta = removalHostId
      ? readWorktreeMetaForHost(store, worktreeId, removalHostId)
      : store.getWorktreeMeta(worktreeId)
    // Only checkout-deleting paths purge here, so the directory itself is gone.
    const metadataAndHistory = this.removeWorktreeMetadataAndHistory(
      store,
      worktreeId,
      removalHostId,
      { dropAgentTrust: true, keepArchivedMeta: Boolean(meta?.archivedCheckout) }
    )
    this.deps.catalog.invalidateResolvedWorktreeCache()
    this.deps.catalog.invalidateWorktreeScanCacheForRepo(repoId)
    invalidateAuthorizedRootsCacheForRepo(store, repoId)
    await metadataAndHistory
  }

  private dropWorkspaceState(worktreeId: string, lastPublicationEpoch: string | undefined): void {
    const { window, browser, tabs } = this.deps
    this.disownWindowTerminals(worktreeId)
    const removedPublicationEpoch =
      lastPublicationEpoch ?? window.graphAuthority.rendererGeneration ?? undefined
    tabs.fenceRemovedTabList(worktreeId, removedPublicationEpoch ? { removedPublicationEpoch } : {})
    tabs.mobileSessionTabsByWorktree.delete(worktreeId)
    tabs.agentStatusHeartbeat.removeWorktree(worktreeId)
    tabs.acceptedWindowSnapshots.delete(worktreeId)
    tabs.sessionTabsPublication.cancelScheduled(worktreeId)
    tabs.notifyMobileSessionTabsRemoved(worktreeId)
    dropRemovedWorktreeProcessState(worktreeId)
    browser.releaseRemovedWorktreeHostSessions(worktreeId, 'worktree-removal')
  }

  /** Keeps surviving paired PTYs from being rescued into a recreated occupant of the same path. */
  private disownWindowTerminals(worktreeId: string): void {
    const { pairedRendererTerminals } = this.deps.tabs
    for (const ptyId of pairedRendererTerminals.ptyIds) {
      const ptyWorktreeId = this.deps.records.ptysById.get(ptyId)?.worktreeId
      if (ptyWorktreeId && worktreeIdsEqual(ptyWorktreeId, worktreeId)) {
        pairedRendererTerminals.setOwned(ptyId, false)
      }
    }
  }

  private async stopMissingWorktreePty(
    ptyId: string,
    stop: () => Promise<boolean>
  ): Promise<{ stopped: boolean; owner: boolean }> {
    const { ptysById, intentionalPtyStops } = this.deps.records
    const incarnation = ptysById.get(ptyId)?.incarnationId ?? null
    const settle = intentionalPtyStops.mark(ptyId, 'missing-worktree', incarnation)
    let stopped = false
    try {
      stopped = await stop()
      return { stopped, owner: stopped }
    } finally {
      settle(stopped)
    }
  }
}
