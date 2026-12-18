import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { personWorkspacePartition } from '../../../shared/workspace-session/teammate-homes-session-partition'
import { isFloatingWorkspaceId } from '../../../shared/workspace/identity/floating-workspace-worktree'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../shared/worktree/host-qualified-identity'
import { composeWorktreeId, splitWorktreeId, worktreeIdsEqual } from '../../../shared/worktree/id'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { WorkspaceLayoutReads } from '../terminal/surface/workspace-layout-stream'
import { partitionHoldsWorktree } from '../workspaces/session-hosts/twin-repo-session-host'
import type { WindowOwnershipService } from './window-ownership'

export type PureClientRemoteHostLookup = {
  readonly hasActivePureClientEnvironments?: () => boolean
  readonly pureClientHostsForWorkspace?: (worktreeId: string) => readonly ExecutionHostId[]
  readonly isPureClientHost?: (hostId: ExecutionHostId) => boolean
}

export type PureClientWorkspaceIdentityDeps = {
  readonly remoteServerLayouts: PureClientRemoteHostLookup | null | undefined
  readonly windowOwnership: Pick<WindowOwnershipService, 'hasNonMainOwners' | 'groups'>
  readonly getStore: () => RuntimeStore | null
  readonly readLocalLayoutPartition: () => ReturnType<WorkspaceLayoutReads['readPartition']>
  readonly getLocalResolvedWorktrees: () =>
    | readonly { readonly id: string; readonly hostId?: string | null }[]
    | null
    | undefined
  readonly hasPendingLocalWorktree: (identity: WorkspaceIdentity) => boolean
}

function hasLocalRepoAtExactPath(
  store: RuntimeStore,
  repoId: string,
  workspaceKey: string
): boolean {
  const hostRepo = store.getRepoForHost?.(repoId, LOCAL_EXECUTION_HOST_ID)
  if (hostRepo) {
    return worktreeIdsEqual(composeWorktreeId(repoId, hostRepo.path), workspaceKey)
  }
  const fallbackRepo = store.getRepo?.(repoId)
  return Boolean(
    fallbackRepo &&
    getRepoExecutionHostId(fallbackRepo) === LOCAL_EXECUTION_HOST_ID &&
    worktreeIdsEqual(composeWorktreeId(repoId, fallbackRepo.path), workspaceKey)
  )
}

function hasActualLocalWorkspace(
  deps: PureClientWorkspaceIdentityDeps,
  workspaceKey: string,
  localIdentity: WorkspaceIdentity
): boolean {
  if (isFloatingWorkspaceId(workspaceKey) || personWorkspacePartition(workspaceKey) !== null) {
    return true
  }
  const store = deps.getStore()
  const scope = parseWorkspaceKey(workspaceKey)
  if (scope?.type === 'folder' && store?.getFolderWorkspace?.(scope.folderWorkspaceId)) {
    return true
  }
  if (
    deps.hasPendingLocalWorktree(localIdentity) ||
    Boolean(store?.getWorktreeMetaForHost?.(workspaceKey, LOCAL_EXECUTION_HOST_ID)) ||
    partitionHoldsWorktree(store?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID), workspaceKey) ||
    deps.readLocalLayoutPartition()?.layout.workspaces[workspaceKey] !== undefined
  ) {
    return true
  }
  const localWorktrees = deps.getLocalResolvedWorktrees()
  if (
    localWorktrees?.some(
      (wt) =>
        worktreeIdsEqual(wt.id, workspaceKey) &&
        (normalizeExecutionHostId(wt.hostId) ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID
    )
  ) {
    return true
  }
  const split = splitWorktreeId(workspaceKey)
  return Boolean(split && store && hasLocalRepoAtExactPath(store, split.repoId, workspaceKey))
}

/**
 * Resolve an unqualified key that fell back to `local|<key>` to its active pure-client remote host
 * iff exactly one pure-client environment holds it and no local workspace or other claim conflicts.
 */
export function resolvePureClientFallbackWorkspaceIdentity(
  deps: PureClientWorkspaceIdentityDeps,
  resolved: WorkspaceIdentity
): WorkspaceIdentity {
  const remote = deps.remoteServerLayouts
  if (
    getExecutionHostIdFromWorktreeHostIdentity(resolved) !== LOCAL_EXECUTION_HOST_ID ||
    !remote?.hasActivePureClientEnvironments?.()
  ) {
    return resolved
  }
  const workspaceKey = getWorktreeIdFromHostIdentity(resolved)
  const cacheHosts = remote.pureClientHostsForWorkspace?.(workspaceKey) ?? []
  if (cacheHosts.length > 1) {
    return resolved
  }
  let candidate: ExecutionHostId | null = cacheHosts[0] ?? null
  if (deps.windowOwnership.hasNonMainOwners()) {
    for (const keys of deps.windowOwnership.groups.nonMainWorkspaceKeySets()) {
      for (const ws of keys) {
        if (getWorktreeIdFromHostIdentity(ws) !== workspaceKey) {
          continue
        }
        const hostId = getExecutionHostIdFromWorktreeHostIdentity(ws)
        if (!hostId || hostId === LOCAL_EXECUTION_HOST_ID || !remote.isPureClientHost?.(hostId)) {
          return resolved
        }
        if (candidate !== null && candidate !== hostId) {
          return resolved
        }
        candidate = hostId
      }
    }
  }
  if (!candidate || hasActualLocalWorkspace(deps, workspaceKey, resolved)) {
    return resolved
  }
  return workspaceIdentityOf(candidate, workspaceKey)
}
