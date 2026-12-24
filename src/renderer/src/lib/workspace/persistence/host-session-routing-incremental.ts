// Incremental update of memoized host routing indexes for pure non-contested worktree/repo deletions.

import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { HostRoutingState } from './host-session-routing-memo'

export type RoutingInternalIndexes = {
  repoHostById: Map<string, ExecutionHostId | null>
  claims: Map<string, Set<ExecutionHostId>>
  restoredPrimaryByWorktreeId: Map<string, ExecutionHostId>
  repoIdByWorktreeId: Map<string, string>
  runtimeHostIdByWorktreeId: Map<string, ExecutionHostId | null>
}

export function tryUpdateRoutingIndexesIncrementally(
  prevInputs: HostRoutingState,
  prevIndexes: RoutingInternalIndexes,
  next: HostRoutingState
): RoutingInternalIndexes | null {
  if (
    prevInputs.contestedPrimaryHostBySessionKey !== next.contestedPrimaryHostBySessionKey ||
    prevInputs.restoredRuntimeHostIdByWorkspaceSessionKey !==
      next.restoredRuntimeHostIdByWorkspaceSessionKey ||
    selectFolderWorkspaces(prevInputs) !== selectFolderWorkspaces(next) ||
    prevInputs.projectGroups !== next.projectGroups ||
    prevInputs.hydratedRuntimeSessionHostIds !== next.hydratedRuntimeSessionHostIds ||
    prevInputs.contestedHostWorkspaceSessions !== next.contestedHostWorkspaceSessions
  ) {
    return null
  }
  const prevWorktrees = selectWorktreesByRepo(prevInputs)
  const nextWorktrees = selectWorktreesByRepo(next)
  let nextRepoHostById = prevIndexes.repoHostById
  if (prevInputs.repos !== next.repos) {
    // Only handle pure non-twin repo deletions incrementally (compare by id + host so fresh IPC repo snapshots qualify).
    if (next.repos.length >= prevInputs.repos.length) {
      return null
    }
    const nextRepoHosts = new Map<string, ExecutionHostId | null>()
    for (const repo of next.repos) {
      const hostId = getRepoExecutionHostId(repo)
      const existing = nextRepoHosts.get(repo.id)
      nextRepoHosts.set(
        repo.id,
        existing === undefined ? hostId : existing === hostId ? hostId : null
      )
    }
    const removedRepoIds = new Set<string>()
    for (const repo of prevInputs.repos) {
      if (!nextRepoHosts.has(repo.id)) {
        removedRepoIds.add(repo.id)
        continue
      }
      if (nextRepoHosts.get(repo.id) !== prevIndexes.repoHostById.get(repo.id)) {
        return null
      }
    }
    for (const repoId of nextRepoHosts.keys()) {
      if (!prevIndexes.repoHostById.has(repoId)) {
        return null
      }
    }
    nextRepoHostById = new Map(prevIndexes.repoHostById)
    for (const repoId of removedRepoIds) {
      nextRepoHostById.delete(repoId)
    }
  }
  const removedWorktreeIds: string[] = []
  const nextRepoKeys = Object.keys(nextWorktrees)
  let nextRepoIdx = 0
  for (const [repoId, prevList] of Object.entries(prevWorktrees)) {
    const nextHasRepo = nextRepoIdx < nextRepoKeys.length && nextRepoKeys[nextRepoIdx] === repoId
    if (nextHasRepo) {
      nextRepoIdx += 1
    } else if (Object.hasOwn(nextWorktrees, repoId)) {
      return null
    }
    const nextList = nextHasRepo ? nextWorktrees[repoId] : undefined
    if (nextList === prevList) {
      continue
    }
    if (nextList && nextList.length >= prevList.length) {
      return null
    }
    // Verify nextList is an order-preserving subsequence of prevList with identical ownership fields
    // so Map insertion order in claims matches buildHostSessionRoutingFresh exactly.
    let nextIdx = 0
    for (const before of prevList) {
      const after = nextList && nextIdx < nextList.length ? nextList[nextIdx] : undefined
      if (after && after.id === before.id) {
        if (
          before.repoId !== after.repoId ||
          before.hostId !== after.hostId ||
          before.runtimeOwnerEnvironmentId !== after.runtimeOwnerEnvironmentId
        ) {
          return null
        }
        nextIdx += 1
        continue
      }
      if (
        (prevIndexes.claims.get(before.id)?.size ?? 0) > 1 ||
        prevIndexes.runtimeHostIdByWorktreeId.has(before.id)
      ) {
        return null
      }
      removedWorktreeIds.push(before.id)
    }
    if (nextList && nextIdx !== nextList.length) {
      return null
    }
  }
  if (nextRepoIdx !== nextRepoKeys.length) {
    return null
  }
  const nextClaims = new Map(prevIndexes.claims)
  const nextRepoIdByWorktreeId = new Map(prevIndexes.repoIdByWorktreeId)
  for (const wtId of removedWorktreeIds) {
    nextClaims.delete(wtId)
    nextRepoIdByWorktreeId.delete(wtId)
  }
  return {
    repoHostById: nextRepoHostById,
    claims: nextClaims,
    restoredPrimaryByWorktreeId: prevIndexes.restoredPrimaryByWorktreeId,
    repoIdByWorktreeId: nextRepoIdByWorktreeId,
    runtimeHostIdByWorktreeId: prevIndexes.runtimeHostIdByWorktreeId
  }
}
