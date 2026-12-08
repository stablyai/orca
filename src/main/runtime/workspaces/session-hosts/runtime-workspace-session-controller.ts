import {
  getConnectionExecutionHostId,
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import '../../../../shared/folder-workspaces/folder-workspace-execution-host'
import { getFolderWorkspaceHostId } from '../../../../shared/folder-workspaces/folder-workspace-host-id'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getRepoIdFromWorktreeId, splitWorktreeId } from '../../../../shared/worktree/id'
import { workspaceSessionPartitionHostId } from '../../../../shared/workspace-session/workspace-session-partition-owner'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { workspaceSessionListsTerminalTab } from '../../../../shared/workspace-session/workspace-session-terminal-tab-close'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { PartitionRuntimeOwnedPtyCandidateCache } from '../../session-lifecycle/projection/runtime-owned-pty-candidate-cache'
import { resolveTwinRepoSessionHostId, type CachedWorktreeHost } from './twin-repo-session-host'
import {
  isExecutionHostPartition,
  personWorkspacePartition,
  TEAMMATE_HOMES_SESSION_PARTITION,
  type WorkspaceSessionPartitionId
} from '../../../../shared/workspace-session/teammate-homes-session-partition'

/** Match window save routing without repo lookup; mixed-host folders may route here but still refuse terminal starts. */
function layoutOwnerFolderHostId(workspace: FolderWorkspace, store: RuntimeStore): ExecutionHostId {
  return getFolderWorkspaceHostId(workspace, store.getProjectGroups?.() ?? [])
}

type RuntimeWorkspaceSessionDependencies = {
  getStore: () => RuntimeStore | null
  resolveFolderConnectionId: (workspace: FolderWorkspace) => string | null
  hasRuntimeOwnedPtyCandidate: (
    session: WorkspaceSessionState,
    worktreeId: string,
    tabs: WorkspaceSessionState['tabsByWorktree'][string],
    expiredLeaseTabIdsByWorktree?: ReadonlyMap<string, ReadonlySet<string | undefined>>
  ) => boolean
  collectRecentExpiredSshLeaseTabIdsByWorktree?: () => ReadonlyMap<
    string,
    ReadonlySet<string | undefined>
  >
  getCachedWorktrees?: () => readonly CachedWorktreeHost[] | null
}

export class RuntimeWorkspaceSessionController {
  private readonly candidateCache = new PartitionRuntimeOwnedPtyCandidateCache()

  constructor(private readonly deps: RuntimeWorkspaceSessionDependencies) {}

  private getPreferredHostId(
    worktreeId: string,
    store: RuntimeStore
  ): WorkspaceSessionPartitionId | null {
    const person = personWorkspacePartition(worktreeId)
    if (person) {
      return person
    }
    const scope = parseWorkspaceKey(worktreeId)
    if (scope?.type === 'folder') {
      const workspace = store.getFolderWorkspace?.(scope.folderWorkspaceId)
      if (!workspace) {
        return null
      }
      if (ORCA_LAYOUT_OWNER_IS_MAIN) {
        return layoutOwnerFolderHostId(workspace, store)
      }
      // Explicit folder host wins; connectionId is the fallback for records predating host ids.
      if (workspace.executionHostId != null) {
        const parsedHostId = parseExecutionHostId(workspace.executionHostId)?.id
        if (!parsedHostId) {
          return null
        }
        return parsedHostId
      }
      return getConnectionExecutionHostId(this.deps.resolveFolderConnectionId(workspace))
    }
    const resolvedWorktreeId = scope?.type === 'worktree' ? scope.worktreeId : worktreeId
    const repoId = getRepoIdFromWorktreeId(resolvedWorktreeId)
    const twinHostId = this.getTwinRepoHostId(store, repoId, resolvedWorktreeId)
    if (twinHostId) {
      return twinHostId
    }
    const repo = store?.getRepo?.(repoId)
    return repo
      ? workspaceSessionPartitionHostId(getRepoExecutionHostId(repo))
      : LOCAL_EXECUTION_HOST_ID
  }

  // A twin repo's first row is arbitrary; match the window's chosen save host.
  private getTwinRepoHostId(
    store: RuntimeStore,
    repoId: string,
    worktreeId: string,
    repos?: readonly Repo[]
  ): ExecutionHostId | null {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN || !splitWorktreeId(worktreeId)) {
      return null
    }
    if (store.getRepoRegistrations) {
      const registrations = store.getRepoRegistrations(repoId)
      if (registrations.length < 2) {
        return null
      }
      return resolveTwinRepoSessionHostId(
        store,
        registrations,
        repoId,
        worktreeId,
        this.deps.getCachedWorktrees?.() ?? null
      )
    }
    // Only registered repos can have twins; avoid hydrating the inventory on every routing lookup.
    const inventory = repos ?? (store.getRepo?.(repoId) ? store.getRepos?.() : undefined)
    return inventory
      ? resolveTwinRepoSessionHostId(
          store,
          inventory,
          repoId,
          worktreeId,
          this.deps.getCachedWorktrees?.() ?? null
        )
      : null
  }

  private resolveHostId(
    worktreeId: string,
    preferredHostId: ExecutionHostId,
    persistedHostIds: readonly ExecutionHostId[],
    getWorkspaceSession: (hostId: ExecutionHostId) => WorkspaceSessionState
  ): ExecutionHostId {
    const hasPersistedTabs = (hostId: ExecutionHostId): boolean =>
      (getWorkspaceSession(hostId).tabsByWorktree[worktreeId]?.length ?? 0) > 0
    // Only runtime ids rotate. Empty SSH/local partitions are authoritative; same-id workspaces on other hosts are never fallback owners.
    if (
      parseExecutionHostId(preferredHostId)?.kind !== 'runtime' ||
      hasPersistedTabs(preferredHostId)
    ) {
      return preferredHostId
    }
    const persistedOwners = persistedHostIds.filter(
      (hostId) => hostId !== preferredHostId && hasPersistedTabs(hostId)
    )
    return persistedOwners.length === 1 ? persistedOwners[0]! : preferredHostId
  }

  tryGetHostId(worktreeId: string): WorkspaceSessionPartitionId | null {
    const store = this.deps.getStore()
    if (!store) {
      return null
    }
    const preferredHostId = this.getPreferredHostId(worktreeId, store)
    if (!preferredHostId || preferredHostId === TEAMMATE_HOMES_SESSION_PARTITION) {
      return preferredHostId
    }
    if (ORCA_LAYOUT_OWNER_IS_MAIN && parseExecutionHostId(preferredHostId)?.kind !== 'runtime') {
      return preferredHostId
    }
    const persistedHostIds = store?.getWorkspaceSessionHostIds?.()
    if (!store.getWorkspaceSession || !persistedHostIds) {
      return preferredHostId
    }
    return this.resolveHostId(worktreeId, preferredHostId, persistedHostIds, (hostId) =>
      store.getWorkspaceSession!(hostId)
    )
  }

  getHostId(worktreeId: string): WorkspaceSessionPartitionId {
    const hostId = this.tryGetHostId(worktreeId)
    if (!hostId) {
      throw new Error('folder_workspace_not_found')
    }
    return hostId
  }

  /** Find partitions owning this exact tab, routed first; fall back to the route only when none owns it. Worktree ids repeat across hosts. */
  getHostIdsForTab(worktreeId: string, tabId: string): WorkspaceSessionPartitionId[] {
    const routedHostId = this.tryGetHostId(worktreeId)
    if (!routedHostId) {
      return []
    }
    const store = this.deps.getStore()
    if (!store?.getWorkspaceSession) {
      return [routedHostId]
    }
    const holders = [
      ...new Set([routedHostId, ...(store.getWorkspaceSessionHostIds?.() ?? [])])
    ].filter((hostId) => {
      const session = store.getWorkspaceSession!(hostId)
      return session ? workspaceSessionListsTerminalTab(session, worktreeId, tabId) : false
    })
    return holders.length > 0 ? holders : [routedHostId]
  }

  get(worktreeId: string): WorkspaceSessionState | null {
    const hostId = this.tryGetHostId(worktreeId)
    return hostId ? (this.deps.getStore()?.getWorkspaceSession?.(hostId) ?? null) : null
  }

  /** The session only when the worktree's own host partition owns it, not a rotated-owner fallback. */
  getOwnPartition(worktreeId: string): WorkspaceSessionState | null {
    const store = this.deps.getStore()
    const hostId = store ? this.getPreferredHostId(worktreeId, store) : null
    return hostId && hostId === this.tryGetHostId(worktreeId)
      ? (store?.getWorkspaceSession?.(hostId) ?? null)
      : null
  }

  setForWorktree(worktreeId: string, session: WorkspaceSessionState): void {
    this.deps.getStore()?.setWorkspaceSession?.(session, this.getHostId(worktreeId))
  }

  getKnownWorktreeIds(): Set<string> {
    const store = this.deps.getStore()
    const repos = store?.getRepos?.() ?? []
    const repoIds = new Set(repos.map((repo) => repo.id))
    const hostIds = new Set<ExecutionHostId>(['local'])
    for (const repo of repos) {
      hostIds.add(getRepoExecutionHostId(repo))
    }
    const worktreeIds = new Set<string>()
    for (const hostId of hostIds) {
      const session = store?.getWorkspaceSession?.(hostId)
      for (const worktreeId of Object.keys(session?.tabsByWorktree ?? {})) {
        if (repoIds.has(getRepoIdFromWorktreeId(worktreeId))) {
          worktreeIds.add(worktreeId)
        }
      }
    }
    return worktreeIds
  }

  getHydrationTargets(includeAllPersistedWorktrees: boolean): Map<string, WorkspaceSessionState> {
    const store = this.deps.getStore()
    if (!store) {
      return new Map()
    }
    const repos = store?.getRepos?.() ?? []
    const repoHostIdByRepoId = new Map<string, ExecutionHostId>()
    const twinRepoIds = new Set<string>()
    for (const repo of repos) {
      if (repoHostIdByRepoId.has(repo.id)) {
        twinRepoIds.add(repo.id)
      }
      repoHostIdByRepoId.set(repo.id, getRepoExecutionHostId(repo))
    }
    const folderHostIdByWorkspaceId = new Map(
      (store?.getFolderWorkspaces?.() ?? []).map((workspace) => {
        if (ORCA_LAYOUT_OWNER_IS_MAIN) {
          return [workspace.id, layoutOwnerFolderHostId(workspace, store)] as const
        }
        const explicitHostId =
          workspace.executionHostId != null
            ? (parseExecutionHostId(workspace.executionHostId)?.id ?? null)
            : null
        const connectionId = explicitHostId ? null : this.deps.resolveFolderConnectionId(workspace)
        return [workspace.id, explicitHostId ?? getConnectionExecutionHostId(connectionId)] as const
      })
    )
    const hostIds = new Set<WorkspaceSessionPartitionId>(['local'])
    for (const repo of repos) {
      hostIds.add(getRepoExecutionHostId(repo))
    }
    for (const hostId of store?.getAllWorkspaceSessionPartitionIds?.() ?? []) {
      hostIds.add(hostId)
    }

    const targets = new Map<string, WorkspaceSessionState>()
    const sessionsByHostId = new Map<WorkspaceSessionPartitionId, WorkspaceSessionState>()
    for (const hostId of hostIds) {
      const session = store?.getWorkspaceSession?.(hostId)
      if (!session) {
        continue
      }
      sessionsByHostId.set(hostId, session)
    }
    const executionSessionHostIds = [...sessionsByHostId.keys()].filter(isExecutionHostPartition)
    const expiredLeaseTabIdsByWorktree = !includeAllPersistedWorktrees
      ? this.deps.collectRecentExpiredSshLeaseTabIdsByWorktree?.()
      : undefined
    for (const [hostId, session] of sessionsByHostId) {
      const worktreeIds = this.candidateCache.getWorktreeIdsForPartition(
        hostId,
        session,
        includeAllPersistedWorktrees,
        this.deps.hasRuntimeOwnedPtyCandidate,
        expiredLeaseTabIdsByWorktree
      )
      for (const worktreeId of worktreeIds) {
        const scope = parseWorkspaceKey(worktreeId)
        const rawWorktreeId = scope?.type === 'worktree' ? scope.worktreeId : worktreeId
        const repoId = getRepoIdFromWorktreeId(rawWorktreeId)
        const catalogOwnerHostId =
          scope?.type === 'folder'
            ? (folderHostIdByWorkspaceId.get(scope.folderWorkspaceId) ?? null)
            : ((twinRepoIds.has(repoId)
                ? this.getTwinRepoHostId(store, repoId, rawWorktreeId, repos)
                : null) ??
              repoHostIdByRepoId.get(repoId) ??
              LOCAL_EXECUTION_HOST_ID)
        const ownerHostId =
          personWorkspacePartition(worktreeId) ??
          this.resolveHostId(
            worktreeId,
            catalogOwnerHostId ?? LOCAL_EXECUTION_HOST_ID,
            executionSessionHostIds,
            (candidateHostId) =>
              sessionsByHostId.get(candidateHostId) ?? store.getWorkspaceSession!(candidateHostId)
          )
        if (ownerHostId === hostId) {
          targets.set(worktreeId, session)
        }
      }
    }
    return targets
  }
}
