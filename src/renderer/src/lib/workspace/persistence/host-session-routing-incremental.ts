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
  for (const repoId of Object.keys(nextWorktrees)) {
    if (!Object.hasOwn(prevWorktrees, repoId)) {
      return null
    }
  }
  for (const [repoId, prevList] of Object.entries(prevWorktrees)) {
    const nextList = Object.hasOwn(nextWorktrees, repoId) ? nextWorktrees[repoId] : undefined
    if (nextList === prevList) {
      continue
    }
    if (nextList && nextList.length > prevList.length) {
      return null
    }
    const nextIds = nextList ? new Set(nextList.map((w) => w.id)) : null
    if (nextList) {
      const prevById = new Map(prevList.map((w) => [w.id, w]))
      for (const wt of nextList) {
        const before = prevById.get(wt.id)
        if (
          !before ||
          before.repoId !== wt.repoId ||
          before.hostId !== wt.hostId ||
          before.runtimeOwnerEnvironmentId !== wt.runtimeOwnerEnvironmentId
        ) {
          return null
        }
      }
    }
    for (const wt of prevList) {
      if (nextIds?.has(wt.id)) {
        continue
      }
      if (
        (prevIndexes.claims.get(wt.id)?.size ?? 0) > 1 ||
        prevIndexes.runtimeHostIdByWorktreeId.has(wt.id)
      ) {
        return null
      }
      removedWorktreeIds.push(wt.id)
    }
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
