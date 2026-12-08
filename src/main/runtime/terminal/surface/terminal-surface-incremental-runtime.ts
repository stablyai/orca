// Incremental route & projected-workspace planning for runtime:* partition updates.

import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { ProjectedWorkspace } from './projected-workspaces-by-worktree'
import { partialReloadKeysBetween } from './workspace-layout-partition-merge'

export type TouchedPartition = {
  partitionIndex: number
  hostId: WorkspaceSessionPartitionId
  isRuntime: boolean
  prev: LoadedWorkspaceLayoutRead
  partition: LoadedWorkspaceLayoutRead
  keys: Set<string>
}

export function collectTouchedPartitions(
  hostIds: readonly WorkspaceSessionPartitionId[],
  projectedHostIds: readonly WorkspaceSessionPartitionId[],
  loaded: readonly (LoadedWorkspaceLayoutRead | null)[],
  projectedFrom: readonly (LoadedWorkspaceLayoutRead | null)[]
): TouchedPartition[] | null {
  if (
    hostIds.length !== projectedHostIds.length ||
    !hostIds.every((id, i) => id === projectedHostIds[i])
  ) {
    return null
  }
  const touched: TouchedPartition[] = []
  for (let i = 0; i < hostIds.length; i++) {
    const next = loaded[i]
    const prev = projectedFrom[i]
    if (next === prev) {
      continue
    }
    const hostId = hostIds[i]!
    if (!prev || !next) {
      return null
    }
    const isRuntime = parseExecutionHostId(hostId)?.kind === 'runtime'
    const keys = partialReloadKeysBetween(prev, next, { allowMoved: isRuntime })
    if (!keys) {
      return null
    }
    touched.push({ partitionIndex: i, hostId, isRuntime, prev, partition: next, keys })
  }
  return touched
}

export function applyRouteChanges(
  routes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>,
  routesToDelete: ReadonlySet<string>,
  routesToSet: ReadonlyMap<string, WorkspaceSessionPartitionId | null>
): Map<string, WorkspaceSessionPartitionId | null> | null {
  if (routesToDelete.size === 0 && routesToSet.size === 0) {
    return null
  }
  const nextRoutes = new Map(routes)
  for (const key of routesToDelete) {
    nextRoutes.delete(key)
  }
  for (const [key, home] of routesToSet) {
    nextRoutes.set(key, home)
  }
  return nextRoutes
}

export type RuntimeProjectedUpdate = {
  partitionIndex: number
  partition: LoadedWorkspaceLayoutRead
  key: string
  workspace: WorkspaceLayout
}

/** Plan incremental updates for one touched key on a runtime:* partition; false forces a full surface rebuild. */
export function planRuntimeIncrementalKey(args: {
  partitionIndex: number
  hostId: WorkspaceSessionPartitionId
  prev: LoadedWorkspaceLayoutRead
  partition: LoadedWorkspaceLayoutRead
  key: string
  workspace: WorkspaceLayout | undefined
  routes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>
  projectedWorkspaces: ReadonlyMap<string, ProjectedWorkspace>
  projectedPartitionByWorktree: ReadonlyMap<string, number>
  homeOf: (key: string) => WorkspaceSessionPartitionId | null
  existsInOtherPartition: (partitionIndex: number, key: string) => boolean
  addedRuntimeWorktrees: Set<string>
  runtimeProjectedUpdates: RuntimeProjectedUpdate[]
  routesToDelete: Set<string>
  routesToSet: Map<string, WorkspaceSessionPartitionId | null>
}): boolean {
  const {
    partitionIndex,
    hostId,
    prev,
    partition,
    key,
    workspace,
    routes,
    projectedWorkspaces,
    projectedPartitionByWorktree,
    homeOf,
    existsInOtherPartition,
    addedRuntimeWorktrees,
    runtimeProjectedUpdates,
    routesToDelete,
    routesToSet
  } = args
  const prevRoute = routes.get(key)
  // A runtime:* edit touching a local-routed key can add, edit, or remove a spilled tab.
  if (prevRoute === LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  if (!workspace) {
    const prevWorkspace = prev.layout.workspaces[key]
    if (
      prevWorkspace &&
      projectedWorkspaces.get(prevWorkspace.worktreeId)?.key === key &&
      projectedPartitionByWorktree.get(prevWorkspace.worktreeId) === partitionIndex
    ) {
      return false
    }
    if (routes.has(key)) {
      if (existsInOtherPartition(partitionIndex, key)) {
        if (homeOf(key) !== prevRoute) {
          return false
        }
      } else {
        routesToDelete.add(key)
      }
    }
    return true
  }
  const home = homeOf(key)
  if (home === LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  if (routes.has(key) && home !== prevRoute) {
    return false
  }
  if (home === hostId) {
    const prevWorkspace = prev.layout.workspaces[key]
    if (prevWorkspace && prevWorkspace.worktreeId !== workspace.worktreeId) {
      return false
    }
    const existing = projectedWorkspaces.get(workspace.worktreeId)
    const existingPartition = projectedPartitionByWorktree.get(workspace.worktreeId)
    if (!routes.has(key)) {
      if (
        addedRuntimeWorktrees.has(workspace.worktreeId) ||
        (existing && (existingPartition ?? Number.MAX_SAFE_INTEGER) >= partitionIndex)
      ) {
        return false
      }
      if (!existing) {
        addedRuntimeWorktrees.add(workspace.worktreeId)
        runtimeProjectedUpdates.push({ partitionIndex, partition, key, workspace })
      }
      routesToSet.set(key, home)
    } else if (existing?.key === key && existingPartition === partitionIndex) {
      runtimeProjectedUpdates.push({ partitionIndex, partition, key, workspace })
    }
  } else if (!routes.has(key)) {
    routesToSet.set(key, home)
  }
  return true
}
