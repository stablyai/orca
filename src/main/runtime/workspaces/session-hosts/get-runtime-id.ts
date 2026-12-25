import { crewWorkspaceNames } from '../../orchestration/crew/crew-workspace-names'
import { isDeepStrictEqual } from 'node:util'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  executionHostOfPartition,
  type WorkspaceSessionPartitionId
} from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  floatingWorkspaceToWorktree,
  isFloatingWorkspaceId
} from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { RuntimeRestartRecovery } from '../../orchestration/terminal-authority/runtime-restart-recovery'
import {
  TerminalSurfaceIdentity,
  type ExactPersistedTerminalSurface,
  type ExactTerminalSurface
} from '../persisted-surfaces/terminal-surface-identity'
import { MobileSessionSurfaceMembership } from '../../session-tabs/restoration/mobile-session-surface-membership'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import {
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-table'
import { twinRepoRouteListingToken } from './twin-repo-session-host'
import type {
  WorkerTargetPick,
  WorkerTargetRequest
} from '../../orchestration/hosts/host-target-pick'
import {
  runtimeFederationLeases,
  stopRuntimeFederationLeases
} from '../../orchestration/federation/lease/runtime-federation-leases'

export abstract class OrcaRuntimeWithGetRuntimeId extends RuntimeRestartRecovery {
  /** Leases on the paired servers that run this Orca's work: list, subscribe to lost/restarted, resolve. */
  getFederationLeases() {
    return runtimeFederationLeases(this, () => this.orchestrationEnvironmentTransport)
  }

  /** Where a worker may be (re)started, best first, by the host registry's placement filters. */
  async pickWorkerTarget(request: WorkerTargetRequest): Promise<WorkerTargetPick> {
    const { pickWorkerTarget } = await import('../../orchestration/hosts/host-target-pick')
    return pickWorkerTarget(this, request)
  }

  /** The credential gateway address a paired host should use, for the pairing it was given to. */
  async gatewayUrlFor(environmentId: string, peerFingerprint: string): Promise<string | null> {
    const [{ gatewayUrlFor }, server] = await Promise.all([
      import('../../orchestration/hosts/credential-gateway/gateway-host-address'),
      this.resolveOrchestrationWorkerServer(environmentId)
    ])
    return gatewayUrlFor(
      this.getOrchestrationDb(),
      environmentId,
      peerFingerprint,
      server.peerFingerprint
    )
  }

  /** Issues or renews the host's credential gateway client certificate (trust above none only). */
  async ensureGatewayClientCert(environmentId: string) {
    const { ensureGatewayClientCert } =
      await import('../../orchestration/hosts/credential-gateway/gateway-client-issuer')
    return ensureGatewayClientCert(this, environmentId)
  }

  override stopOrchestrationFederationRelay(): void {
    super.stopOrchestrationFederationRelay()
    // Liveness leases stop with the relay, also on a coordinator whose peer-mail relay never started.
    stopRuntimeFederationLeases(this)
  }

  private readonly terminalSurfaceIdentity = new TerminalSurfaceIdentity({
    getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    getOwnWorkspaceSession: (worktreeId) => this.getOwnWorkspaceSessionForWorktree(worktreeId),
    isGraphReady: () => this.graphStatus === 'ready',
    getPty: (ptyId) => this.ptysById.get(ptyId),
    paneOf: (pty) => this.paneOfPty(pty),
    getHandle: (ptyId) => this.handleByPtyId.get(ptyId),
    getTab: (tabId) => this.tabs.get(tabId),
    getLeaf: (tabId, leafId) => this.leaves.get(this.getLeafKey(tabId, leafId)),
    getLeavesForPty: (ptyId) => this.getLeavesForPty(ptyId)
  })

  protected readonly sessionSurfaceMembership = new MobileSessionSurfaceMembership({
    getSnapshot: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
    getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    hasTopologyRevision: (repoId) => this.terminalTopologyRevisionByRepoId.has(repoId),
    hasPersistedSurface: (worktreeId, tabId, leafId) =>
      this.terminalSurfaceIdentity.isPersisted(worktreeId, tabId, leafId),
    getMainOwnedWorkspaces: () => startedMainTerminalSurfaces(this)?.ownedWorkspaces(),
    getPty: (ptyId) => this.ptysById.get(ptyId),
    paneOf: (pty) => this.paneOfPty(pty)
  })

  protected hasExactPersistedTerminalSurfaceIdentity(
    expected: ExactPersistedTerminalSurface
  ): boolean {
    return this.terminalSurfaceIdentity.matchesPersisted(expected)
  }

  protected hasExactTerminalSurfaceIdentity(expected: ExactTerminalSurface): boolean {
    return this.terminalSurfaceIdentity.matchesLive(expected)
  }

  getRuntimeId(): string {
    return this.runtimeId
  }

  getStartedAt(): number {
    return this.startedAt
  }

  protected tryGetWorkspaceSessionHostIdForWorktree(
    worktreeId: string
  ): WorkspaceSessionPartitionId | null {
    return this.workspaceSessions.tryGetHostId(worktreeId)
  }

  protected getTwinRepoRouteListingToken(): unknown {
    return twinRepoRouteListingToken(this.store, this.resolvedWorktrees.peek()?.worktrees)
  }

  /** The machine a workspace's terminals run on, which a session partition is not always. */
  protected tryGetExecutionHostIdForWorktree(worktreeId: string): ExecutionHostId | null {
    const partition = this.workspaceSessions.tryGetHostId(worktreeId)
    return partition && executionHostOfPartition(partition)
  }

  protected getWorkspaceSessionHostIdForWorktree(worktreeId: string): WorkspaceSessionPartitionId {
    return this.workspaceSessions.getHostId(worktreeId)
  }

  // Why by tab: one worktree's tabs can be split across local and runtime partitions (#18202).
  protected getWorkspaceSessionHostIdsForTab(
    worktreeId: string,
    tabId: string
  ): WorkspaceSessionPartitionId[] {
    return this.workspaceSessions.getHostIdsForTab(worktreeId, tabId)
  }

  protected getWorkspaceSessionHostIdForTab(
    worktreeId: string,
    tabId: string
  ): WorkspaceSessionPartitionId {
    return (
      this.workspaceSessions.getHostIdsForTab(worktreeId, tabId)[0] ??
      this.workspaceSessions.getHostId(worktreeId)
    )
  }

  /** Automatic restores re-lock a Windows leftover. A renamed checkout no longer owns this path. */
  protected isRemovingTabWorkspace(worktreeId: string, tabId: string): boolean {
    return (
      (pendingWorktreeRemovals.ownsCheckout(worktreeId) ||
        failedWorktreeRemovals.ownsCheckout(worktreeId)) &&
      executionHostOfPartition(this.getWorkspaceSessionHostIdForTab(worktreeId, tabId)) ===
        LOCAL_EXECUTION_HOST_ID
    )
  }

  getWorkspaceSessionForWorktree(worktreeId: string): WorkspaceSessionState | null {
    return this.workspaceSessions.get(worktreeId)
  }

  protected getOwnWorkspaceSessionForWorktree(worktreeId: string): WorkspaceSessionState | null {
    return this.workspaceSessions.getOwnPartition(worktreeId)
  }

  setWorkspaceSessionForWorktree(worktreeId: string, session: WorkspaceSessionState): void {
    // Only a mounted crew reads names, and a write changes only this worktree's partition.
    const watched = this.crewChanges.hasListeners()
    // A crew kept with nobody reading refreshes names on its next read instead of comparing every write.
    const compared = watched && this.crewChanges.hasActiveListeners()
    const scope = { worktreeId }
    const before = compared
      ? crewWorkspaceNames(this.workspaceSessions.get(worktreeId), scope)
      : null
    this.workspaceSessions.setForWorktree(worktreeId, session)
    if (
      watched &&
      (!compared ||
        !isDeepStrictEqual(
          before,
          crewWorkspaceNames(this.workspaceSessions.get(worktreeId), scope)
        ))
    ) {
      this.crewChanges.notify(new Set(['names']))
    }
  }

  /** This host's own saved sleeping-agent records, folder workspaces included: terminal agent
   *  ids name conversations on this host only, so no other partition or workspace is visited. */
  readLocalSleepingAgentSessions(): Readonly<Record<string, SleepingAgentSessionRecord>> {
    return (
      this.store?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)?.sleepingAgentSessionsByPaneKey ??
      {}
    )
  }

  /** One place's labels as `agent list` shows them, from that host's records by key: its row in
   *  the published catalog, else its own repo and metadata. Never another host's same-id
   *  workspace, and never a scan of every workspace or repo. */
  getWorkspaceLabel(
    worktreeId: string,
    hostId: ExecutionHostId
  ): { workspace: string; repo?: string } | null {
    if (isFloatingWorkspaceId(worktreeId)) {
      return { workspace: floatingWorkspaceToWorktree('').displayName }
    }
    const folder = parseWorkspaceKey(worktreeId)
    if (folder?.type === 'folder') {
      const name = this.store?.getFolderWorkspace?.(folder.folderWorkspaceId)?.name
      return name ? { workspace: name } : null
    }
    const worktree =
      this.resolvedWorktrees.lookup(hostId, worktreeId) ??
      this.worktreeCatalog.forHost(worktreeId, hostId)
    if (!worktree?.displayName) {
      return null
    }
    const repo = this.store?.getRepoForHost?.(worktree.repoId, hostId)
    return { workspace: worktree.displayName, repo: repo?.displayName ?? worktree.repoId }
  }

  protected getKnownWorkspaceSessionWorktreeIds(): Set<string> {
    return this.workspaceSessions.getKnownWorktreeIds()
  }

  protected getWorkspaceSessionHydrationTargets(
    includeAllPersistedWorktrees: boolean
  ): Map<string, WorkspaceSessionState> {
    return this.workspaceSessions.getHydrationTargets(includeAllPersistedWorktrees)
  }
}
