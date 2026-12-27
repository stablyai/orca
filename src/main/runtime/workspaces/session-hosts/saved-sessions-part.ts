import { isDeepStrictEqual } from 'node:util'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  executionHostOfPartition,
  type WorkspaceSessionPartitionId
} from '#shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import {
  floatingWorkspaceToWorktree,
  isFloatingWorkspaceId
} from '#shared/workspace/identity/floating-workspace-worktree'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { RetainedSourcePartitionExclusionCache } from '../../../persistence/migrating-orcad-catalog/retained-source/orcad-retained-source-session'
import { MovedSourceWorkspaceCache } from '../../../persistence/migrating-orcad-catalog/retained-source/orcad-moved-source-workspaces'
import {
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-table'
import { crewWorkspaceNames } from '../../orchestration/crew/crew-workspace-names'
import { SessionPtyOwnership } from '../../session-lifecycle/projection/session-pty-ownership'
import { MobileSessionSurfaceMembership } from '../../session-tabs/restoration/mobile-session-surface-membership'
import { commitRuntimeSessionEdit } from '../../terminal/stop/worktree-terminal-stop'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import type {
  ExactPersistedTerminalSurface,
  ExactTerminalSurface
} from '../persisted-surfaces/terminal-surface-identity'
import { RuntimeWorkspaceSessionController } from './runtime-workspace-session-controller'
import type { SavedSessions, SavedSessionsDeps } from './saved-sessions-contract'
import { twinRepoRouteListingToken } from './twin-repo-session-host'

export class SavedSessionsPart implements SavedSessions {
  readonly workspaceSessions = new RuntimeWorkspaceSessionController({
    getStore: () => this.deps.host.store,
    hasRuntimeOwnedPtyCandidate: (...args) => this.deps.ptyHost.hasOwnedPtyCandidate(...args),
    collectRecentExpiredSshLeaseTabIdsByWorktree: () =>
      this.deps.ptyHost.recentlyExpiredSshTabIds(),
    getCachedWorktrees: () => this.deps.catalog.resolvedWorktrees.peek()?.worktrees ?? null
  })
  readonly sessionPtyOwnership: SessionPtyOwnership
  readonly sessionSurfaceMembership = new MobileSessionSurfaceMembership({
    getSnapshot: (worktreeId) => this.deps.tabs().mobileSessionTabsByWorktree.get(worktreeId),
    getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    hasTopologyRevision: (repoId) => this.deps.records.topologyRevisionByRepo.has(repoId),
    hasPersistedSurface: (worktreeId, tabId, leafId) =>
      this.deps.records.terminalSurfaceIdentity.isPersisted(worktreeId, tabId, leafId),
    getMainOwnedWorkspaces: () =>
      startedMainTerminalSurfaces(this.deps.host.service)?.ownedWorkspaces(),
    getPty: (ptyId) => this.deps.records.ptysById.get(ptyId),
    paneOf: (pty) => this.deps.records.paneOfPty(pty)
  })

  private readonly retainedSourceExclusions = new RetainedSourcePartitionExclusionCache()
  private readonly movedSourceWorkspaces = new MovedSourceWorkspaceCache()

  constructor(private readonly deps: SavedSessionsDeps) {
    const { host, records, ptyHost, tabs } = deps
    this.sessionPtyOwnership = new SessionPtyOwnership(ptyHost.expiredSshPaneLeases, {
      getStartedAt: () => host.startedAt,
      getPty: (ptyId) => records.ptysById.get(ptyId),
      paneOf: (pty) => records.paneOfPty(pty),
      findPtyForTab: (worktreeId, tab) => tabs().findPtyForMobileTerminalTab(worktreeId, tab),
      getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
      isRendererTab: (tabId) => records.tabs.has(tabId),
      setPairedRendererSessionOwnership: (ptyId, owned) =>
        tabs().pairedRendererTerminals.setOwned(ptyId, owned)
    })
  }

  getWorkspaceSessionForWorktree(worktreeId: string): WorkspaceSessionState | null {
    return this.workspaceSessions.get(worktreeId)
  }

  getOwnWorkspaceSessionForWorktree(worktreeId: string): WorkspaceSessionState | null {
    return this.workspaceSessions.getOwnPartition(worktreeId)
  }

  getWorkspaceSessionForHost(hostId: ExecutionHostId): WorkspaceSessionState | null {
    return this.deps.host.store?.getWorkspaceSession?.(hostId) ?? null
  }

  setWorkspaceSessionForWorktree(worktreeId: string, session: WorkspaceSessionState): void {
    const { crewChanges } = this.deps.orchestration
    // Only a mounted crew reads names, and a write changes only this worktree's partition.
    const watched = crewChanges.hasListeners()
    // A crew kept with nobody reading refreshes names on its next read instead of comparing every write.
    const compared = watched && crewChanges.hasActiveListeners()
    const namesBefore = compared ? this.crewNamesIn(worktreeId) : null
    this.workspaceSessions.setForWorktree(worktreeId, session)
    if (!watched) {
      return
    }
    if (!compared || !isDeepStrictEqual(namesBefore, this.crewNamesIn(worktreeId))) {
      crewChanges.notify(new Set(['names']))
    }
  }

  commitWorkspaceSessionEdit(
    hostId: WorkspaceSessionPartitionId,
    edit: (session: WorkspaceSessionState) => WorkspaceSessionState | Error | null
  ): Promise<void> {
    return commitRuntimeSessionEdit(() => this.deps.host.store, hostId, edit)
  }

  getKnownWorkspaceSessionWorktreeIds(): Set<string> {
    return this.workspaceSessions.getKnownWorktreeIds()
  }

  getWorkspaceSessionHydrationTargets(
    includeAllPersistedWorktrees: boolean
  ): Map<string, WorkspaceSessionState> {
    return this.workspaceSessions.getHydrationTargets(includeAllPersistedWorktrees)
  }

  findSessionHostId(worktreeId: string): WorkspaceSessionPartitionId | null {
    return this.workspaceSessions.tryGetHostId(worktreeId)
  }

  layoutStreamHostIdOf(worktreeId: string): WorkspaceSessionPartitionId | null {
    const hostId = this.findSessionHostId(worktreeId)
    const isMoved =
      hostId && this.movedSourceWorkspaces.has(this.deps.host.store, hostId, worktreeId)
    return isMoved ? null : hostId
  }

  findExecutionHostId(worktreeId: string): ExecutionHostId | null {
    const partition = this.findSessionHostId(worktreeId)
    return partition && executionHostOfPartition(partition)
  }

  sessionHostIdOf(worktreeId: string): WorkspaceSessionPartitionId {
    return this.workspaceSessions.getHostId(worktreeId)
  }

  // Why by tab: one worktree's tabs can be split across local and runtime partitions (#18202).
  sessionHostIdsOfTab(worktreeId: string, tabId: string): WorkspaceSessionPartitionId[] {
    return this.workspaceSessions.getHostIdsForTab(worktreeId, tabId)
  }

  sessionHostIdOfTab(worktreeId: string, tabId: string): WorkspaceSessionPartitionId {
    return this.sessionHostIdsOfTab(worktreeId, tabId)[0] ?? this.sessionHostIdOf(worktreeId)
  }

  getTwinRepoRouteListingToken(): unknown {
    const { host, catalog } = this.deps
    return twinRepoRouteListingToken(host.store, catalog.resolvedWorktrees.peek()?.worktrees)
  }

  isRemovingTabWorkspace(worktreeId: string, tabId: string): boolean {
    return (
      (pendingWorktreeRemovals.ownsCheckout(worktreeId) ||
        failedWorktreeRemovals.ownsCheckout(worktreeId)) &&
      executionHostOfPartition(this.sessionHostIdOfTab(worktreeId, tabId)) ===
        LOCAL_EXECUTION_HOST_ID
    )
  }

  isLayoutPartitionExcluded(hostId: string): boolean {
    const { host } = this.deps
    return (
      host.isPureClientPartitionExcluded(hostId) ||
      this.retainedSourceExclusions.isExcluded(host.store, hostId)
    )
  }

  refreshRetainedSourcePartitionExclusions(invalidate: (hostId: ExecutionHostId) => void): void {
    this.retainedSourceExclusions.refresh(this.deps.host.store, invalidate)
    this.movedSourceWorkspaces.refresh(this.deps.host.store, invalidate)
  }

  hasExactPersistedTerminalSurfaceIdentity(expected: ExactPersistedTerminalSurface): boolean {
    return this.deps.records.terminalSurfaceIdentity.matchesPersisted(expected)
  }

  hasExactTerminalSurfaceIdentity(expected: ExactTerminalSurface): boolean {
    return this.deps.records.terminalSurfaceIdentity.matchesLive(expected)
  }

  /** This host's own records, folder workspaces included: a terminal agent id names a conversation on this host only. */
  readLocalSleepingAgentSessions(): Readonly<Record<string, SleepingAgentSessionRecord>> {
    return (
      this.getWorkspaceSessionForHost(LOCAL_EXECUTION_HOST_ID)?.sleepingAgentSessionsByPaneKey ?? {}
    )
  }

  /** One place's labels as `agent list` shows them: its published catalog row, else its own repo and
   *  metadata. Never another host's same-id workspace, and never a scan of every workspace or repo. */
  getWorkspaceLabel(
    worktreeId: string,
    hostId: ExecutionHostId
  ): { workspace: string; repo?: string } | null {
    if (isFloatingWorkspaceId(worktreeId)) {
      return { workspace: floatingWorkspaceToWorktree('').displayName }
    }
    const { host, catalog } = this.deps
    const folder = parseWorkspaceKey(worktreeId)
    if (folder?.type === 'folder') {
      const name = host.store?.getFolderWorkspace?.(folder.folderWorkspaceId)?.name
      return name ? { workspace: name } : null
    }
    const worktree =
      catalog.resolvedWorktrees.lookup(hostId, worktreeId) ??
      catalog.worktreeCatalog.forHost(worktreeId, hostId)
    if (!worktree?.displayName) {
      return null
    }
    const repo = host.store?.getRepoForHost?.(worktree.repoId, hostId)
    return { workspace: worktree.displayName, repo: repo?.displayName ?? worktree.repoId }
  }

  private crewNamesIn(worktreeId: string) {
    return crewWorkspaceNames(this.workspaceSessions.get(worktreeId), { worktreeId })
  }
}
