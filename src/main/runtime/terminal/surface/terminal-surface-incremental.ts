// Incremental updates for TerminalSurfaceIndex when partitions come from partial reloads.

import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type {
  RuntimeSyncedLeaf,
  RuntimeSyncedTab
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { ProjectedWorkspace } from './projected-workspaces-by-worktree'
import {
  assembleWorkspaceSurfaces,
  type MainPaneFacts,
  type WorkspaceSurfaceCache,
  type WorkspaceSurfaces
} from './terminal-surface-workspaces'
import { partialReloadDeltaOf } from './workspace-layout-partition-merge'

const MAX_DELTA_CHAIN = 8

type AssembledSurfaces = {
  tabs: RuntimeSyncedTab[]
  leaves: RuntimeSyncedLeaf[]
  worktreeIds: ReadonlySet<string>
  paneFacts: ReadonlyMap<string, MainPaneFacts>
}

/** Follow partial-reload deltas from `current` back to `previous`; null when a whole reload or move intervened. */
function collectPartialReloadKeys(
  previous: LoadedWorkspaceLayoutRead,
  current: LoadedWorkspaceLayoutRead
): Set<string> | null {
  const keys = new Set<string>()
  let cursor: LoadedWorkspaceLayoutRead = current
  for (let steps = 0; steps < MAX_DELTA_CHAIN; steps++) {
    if (cursor === previous) {
      return keys
    }
    const delta = partialReloadDeltaOf(cursor)
    if (!delta || delta.moved) {
      return null
    }
    for (const key of delta.keys) {
      keys.add(key)
    }
    cursor = delta.previous
  }
  return cursor === previous ? keys : null
}

/** Splice one replaced workspace's share into the assembled surfaces without flattening untouched workspaces. */
function replaceWorkspaceSurfaces(
  previous: AssembledSurfaces,
  previousShares: readonly WorkspaceSurfaces[],
  nextShares: readonly WorkspaceSurfaces[],
  slot: number,
  oldShare: WorkspaceSurfaces,
  newShare: WorkspaceSurfaces
): AssembledSurfaces {
  let tabOffset = 0
  let leafOffset = 0
  for (let i = 0; i < slot; i++) {
    tabOffset += previousShares[i]!.tabs.length
    leafOffset += previousShares[i]!.leaves.length
  }
  const tabs = [
    ...previous.tabs.slice(0, tabOffset),
    ...newShare.tabs,
    ...previous.tabs.slice(tabOffset + oldShare.tabs.length)
  ]
  const leaves = [
    ...previous.leaves.slice(0, leafOffset),
    ...newShare.leaves,
    ...previous.leaves.slice(leafOffset + oldShare.leaves.length)
  ]
  const samePaneKeys =
    oldShare.paneFacts.length === newShare.paneFacts.length &&
    oldShare.paneFacts.every(([key], index) => newShare.paneFacts[index]![0] === key)
  let paneFacts: Map<string, MainPaneFacts>
  if (samePaneKeys) {
    paneFacts = new Map(previous.paneFacts)
    for (const [paneKey, facts] of newShare.paneFacts) {
      paneFacts.set(paneKey, facts)
    }
  } else {
    paneFacts = new Map()
    for (const share of nextShares) {
      for (const [paneKey, facts] of share.paneFacts) {
        paneFacts.set(paneKey, facts)
      }
    }
  }
  const worktreeIds =
    oldShare.worktreeId === newShare.worktreeId
      ? previous.worktreeIds
      : new Set(nextShares.map((share) => share.worktreeId))
  return { tabs, leaves, worktreeIds, paneFacts }
}

export type IncrementalSurfaceState = {
  assembledFrom: readonly WorkspaceSurfaces[]
  shareIndexByKey: ReadonlyMap<string, number>
  tabOwnerByTabId: Map<string, string>
}

export type IncrementalSurfaceUpdateArgs = {
  hostIds: readonly ExecutionHostId[]
  loaded: readonly (LoadedWorkspaceLayoutRead | null)[]
  titles: boolean
  projectedFrom: readonly (LoadedWorkspaceLayoutRead | null)[]
  projectedHostIds: readonly ExecutionHostId[]
  routes: ReadonlyMap<string, ExecutionHostId | null>
  projectedWorkspaces: Map<string, ProjectedWorkspace>
  projectedPartitionByWorktree: Map<string, number>
  workspaceSurfaces: WorkspaceSurfaceCache
  state: IncrementalSurfaceState
  current: AssembledSurfaces
  homeOf: (key: string) => ExecutionHostId | null
}

/** Update only partially reloaded workspaces; null when any workspace moved, re-routed, or collided on a tab id. */
export function applyIncrementalSurfaceUpdate(args: IncrementalSurfaceUpdateArgs): {
  current: AssembledSurfaces
  assembledFrom: readonly WorkspaceSurfaces[]
  changedWorktreeIds: string[]
} | null {
  const {
    hostIds,
    loaded,
    titles,
    projectedFrom,
    projectedHostIds,
    routes,
    projectedWorkspaces,
    projectedPartitionByWorktree,
    workspaceSurfaces,
    state: { assembledFrom, shareIndexByKey, tabOwnerByTabId },
    current,
    homeOf
  } = args
  if (
    hostIds.length !== projectedHostIds.length ||
    !hostIds.every((id, i) => id === projectedHostIds[i])
  ) {
    return null
  }
  const touched: {
    partitionIndex: number
    hostId: ExecutionHostId
    partition: LoadedWorkspaceLayoutRead
    keys: Set<string>
  }[] = []
  for (let i = 0; i < hostIds.length; i++) {
    const next = loaded[i]
    const prev = projectedFrom[i]
    if (next === prev) {
      continue
    }
    const hostId = hostIds[i]!
    // Any runtime partition change may add/remove spilled local tabs; recompute whole.
    if (!prev || !next || parseExecutionHostId(hostId)?.kind === 'runtime') {
      return null
    }
    const keys = collectPartialReloadKeys(prev, next)
    if (!keys) {
      return null
    }
    touched.push({ partitionIndex: i, hostId, partition: next, keys })
  }
  if (touched.length === 0) {
    return { current, assembledFrom, changedWorktreeIds: [] }
  }
  const ownedChanges: {
    partitionIndex: number
    hostId: ExecutionHostId
    partition: LoadedWorkspaceLayoutRead
    key: string
    workspace: WorkspaceLayout
    slot: number
    oldShare: WorkspaceSurfaces
  }[] = []
  for (const { partitionIndex, hostId, partition, keys } of touched) {
    for (const key of keys) {
      const home = homeOf(key)
      if (home !== routes.get(key)) {
        return null
      }
      if (home !== hostId) {
        continue
      }
      const workspace = partition.layout.workspaces[key]
      const slot = shareIndexByKey.get(key)
      if (!workspace || slot === undefined) {
        return null
      }
      const oldShare = assembledFrom[slot]!
      if (workspace.worktreeId !== oldShare.worktreeId) {
        return null
      }
      ownedChanges.push({ partitionIndex, hostId, partition, key, workspace, slot, oldShare })
    }
  }
  const replaced: {
    key: string
    slot: number
    oldShare: WorkspaceSurfaces
    newShare: WorkspaceSurfaces
  }[] = []
  for (const change of ownedChanges) {
    const newShare = workspaceSurfaces.updateOne(
      change.hostId,
      change.partition,
      change.key,
      change.workspace,
      titles
    )
    if (newShare !== change.oldShare) {
      for (const tab of newShare.tabs) {
        const owner = tabOwnerByTabId.get(tab.tabId)
        if (owner !== undefined && owner !== change.key) {
          workspaceSurfaces.clear()
          return null
        }
      }
      replaced.push({
        key: change.key,
        slot: change.slot,
        oldShare: change.oldShare,
        newShare
      })
    }
  }
  const changedWorktreeIds: string[] = []
  for (const { partitionIndex, partition, key, workspace } of ownedChanges) {
    changedWorktreeIds.push(workspace.worktreeId)
    const existing = projectedWorkspaces.get(workspace.worktreeId)
    if (existing?.key === key) {
      projectedWorkspaces.set(workspace.worktreeId, {
        key,
        workspace,
        desktopView: partition.desktopView,
        facts: partition.facts
      })
      projectedPartitionByWorktree.set(workspace.worktreeId, partitionIndex)
    }
  }
  if (replaced.length === 0) {
    return { current, assembledFrom, changedWorktreeIds }
  }
  const nextShares = [...assembledFrom]
  for (const { key, slot, oldShare, newShare } of replaced) {
    for (const tab of oldShare.tabs) {
      if (tabOwnerByTabId.get(tab.tabId) === key) {
        tabOwnerByTabId.delete(tab.tabId)
      }
    }
    for (const tab of newShare.tabs) {
      tabOwnerByTabId.set(tab.tabId, key)
    }
    nextShares[slot] = newShare
  }
  const nextCurrent =
    replaced.length === 1
      ? replaceWorkspaceSurfaces(
          current,
          assembledFrom,
          nextShares,
          replaced[0]!.slot,
          replaced[0]!.oldShare,
          replaced[0]!.newShare
        )
      : assembleWorkspaceSurfaces(nextShares)
  return { current: nextCurrent, assembledFrom: nextShares, changedWorktreeIds }
}
