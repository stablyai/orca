// Structurally-shared assembly metadata for MainTerminalSurfaces: lazy flat arrays, O(1) leaf/tab
// counts, incremental bound-leaf list, and O(1) pane lookup backed by per-workspace shares.

import type {
  RuntimeSyncedLeaf,
  RuntimeSyncedTab
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  WorkspacePartitionedMap,
  type WorkspaceMapBucket
} from '../identity/workspace-partitioned-map'
import type { MainPaneFacts, WorkspaceSurfaces } from './terminal-surface-workspaces'
import {
  insertBoundLeavesForSlots,
  removeBoundLeavesForSlots,
  spliceBoundLeavesForSlot,
  spliceBoundLeavesForSlots
} from './terminal-surface-bound-leaves'

export type AssembledSurfacesShape = {
  tabs: RuntimeSyncedTab[]
  leaves: RuntimeSyncedLeaf[]
  worktreeIds: ReadonlySet<string>
  paneFacts: ReadonlyMap<string, MainPaneFacts>
}

export type AssembledSurfaceMeta = {
  readonly shares: readonly WorkspaceSurfaces[]
  readonly tabCount: number
  readonly leafCount: number
  readonly boundLeaves: readonly RuntimeSyncedLeaf[]
  readonly boundCountBySlot: readonly number[]
}

const assembledMeta = new WeakMap<AssembledSurfacesShape, AssembledSurfaceMeta>()

/** O(1) leaf count without flattening lazy `surfaces.leaves`. */
export function surfaceLeafCount(surfaces: AssembledSurfacesShape): number {
  return assembledMeta.get(surfaces)?.leafCount ?? surfaces.leaves.length
}

/** O(1) incremental bound-leaf list when available, avoiding a full-leaf filter scan. */
export function assembledBoundLeavesOf(
  surfaces: AssembledSurfacesShape
): readonly RuntimeSyncedLeaf[] | undefined {
  return assembledMeta.get(surfaces)?.boundLeaves
}

/** O(workspace leaves) lookup of one pane in assembled surfaces without scanning all workspaces. */
export function findAssembledLeaf(
  surfaces: AssembledSurfacesShape,
  tabId: string,
  leafId: string
): RuntimeSyncedLeaf | null | undefined {
  const meta = assembledMeta.get(surfaces)
  if (!meta || !(surfaces.paneFacts instanceof WorkspacePartitionedMap)) {
    return undefined
  }
  const bucketKey = surfaces.paneFacts.bucketKeyOf(`${tabId}::${leafId}`)
  if (bucketKey === undefined) {
    return null
  }
  const share = meta.shares[Number(bucketKey)]
  if (!share) {
    return null
  }
  for (let i = 0; i < share.leaves.length; i++) {
    const leaf = share.leaves[i]!
    if (leaf.tabId === tabId && leaf.leafId === leafId) {
      return leaf
    }
  }
  return null
}

function createAssembledSurfaces(args: {
  shares: readonly WorkspaceSurfaces[]
  worktreeIds: ReadonlySet<string>
  paneFacts: ReadonlyMap<string, MainPaneFacts>
  tabCount: number
  leafCount: number
  boundLeaves: readonly RuntimeSyncedLeaf[]
  boundCountBySlot: readonly number[]
}): AssembledSurfacesShape {
  const { shares, worktreeIds, paneFacts, tabCount, leafCount, boundLeaves, boundCountBySlot } =
    args
  let materializedTabs: RuntimeSyncedTab[] | null = null
  let materializedLeaves: RuntimeSyncedLeaf[] | null = null
  const result: AssembledSurfacesShape = {
    tabs: [],
    leaves: [],
    worktreeIds,
    paneFacts
  }
  Object.defineProperty(result, 'tabs', {
    enumerable: true,
    configurable: true,
    get: (): RuntimeSyncedTab[] => {
      if (materializedTabs === null) {
        const tabs: RuntimeSyncedTab[] = []
        for (let i = 0; i < shares.length; i++) {
          const shareTabs = shares[i]!.tabs
          for (let j = 0; j < shareTabs.length; j++) {
            tabs.push(shareTabs[j]!)
          }
        }
        materializedTabs = tabs
      }
      return materializedTabs
    }
  })
  Object.defineProperty(result, 'leaves', {
    enumerable: true,
    configurable: true,
    get: (): RuntimeSyncedLeaf[] => {
      if (materializedLeaves === null) {
        const leaves: RuntimeSyncedLeaf[] = []
        for (let i = 0; i < shares.length; i++) {
          const shareLeaves = shares[i]!.leaves
          for (let j = 0; j < shareLeaves.length; j++) {
            leaves.push(shareLeaves[j]!)
          }
        }
        materializedLeaves = leaves
      }
      return materializedLeaves
    }
  })
  assembledMeta.set(result, { shares, tabCount, leafCount, boundLeaves, boundCountBySlot })
  return result
}

/** Assemble MainTerminalSurfaces from workspace shares with structural sharing under main-owned layout. */
export function buildAssembledWorkspaceSurfaces(
  shares: readonly WorkspaceSurfaces[]
): AssembledSurfacesShape {
  const buckets: WorkspaceMapBucket<MainPaneFacts>[] = []
  const worktreeIds = new Set<string>()
  const boundLeaves: RuntimeSyncedLeaf[] = []
  const boundCountBySlot: number[] = []
  let tabCount = 0
  let leafCount = 0
  for (let slot = 0; slot < shares.length; slot++) {
    const share = shares[slot]!
    worktreeIds.add(share.worktreeId)
    tabCount += share.tabs.length
    leafCount += share.leaves.length
    let slotBound = 0
    for (let i = 0; i < share.leaves.length; i++) {
      const leaf = share.leaves[i]!
      if (leaf.ptyId !== null) {
        boundLeaves.push(leaf)
        slotBound += 1
      }
    }
    boundCountBySlot.push(slotBound)
    buckets.push({ bucketKey: String(slot), entries: new Map(share.paneFacts) })
  }
  return createAssembledSurfaces({
    shares,
    worktreeIds,
    paneFacts: WorkspacePartitionedMap.fromBuckets(buckets),
    tabCount,
    leafCount,
    boundLeaves,
    boundCountBySlot
  })
}

/** Structurally-shared single-slot replacement: O(newShare) instead of O(all workspaces). */
export function replaceWorkspaceSurfacesStructural(
  previous: AssembledSurfacesShape,
  nextShares: readonly WorkspaceSurfaces[],
  slot: number,
  oldShare: WorkspaceSurfaces,
  newShare: WorkspaceSurfaces,
  worktreeIds: ReadonlySet<string>
): AssembledSurfacesShape | null {
  const prevMeta = assembledMeta.get(previous)
  if (!prevMeta || !(previous.paneFacts instanceof WorkspacePartitionedMap)) {
    return null
  }
  const paneFacts = previous.paneFacts.replaceSlot(slot, newShare.paneFacts)
  const { boundLeaves, boundCountBySlot } = spliceBoundLeavesForSlot(
    prevMeta.boundLeaves,
    prevMeta.boundCountBySlot,
    slot,
    newShare.leaves
  )
  return createAssembledSurfaces({
    shares: nextShares,
    worktreeIds,
    paneFacts,
    tabCount: prevMeta.tabCount - oldShare.tabs.length + newShare.tabs.length,
    leafCount: prevMeta.leafCount - oldShare.leaves.length + newShare.leaves.length,
    boundLeaves,
    boundCountBySlot
  })
}

/** Structurally-shared batch slot replacement: single pass over bound leaves and slot counts. */
export function replaceWorkspaceSurfacesBatchStructural(
  previous: AssembledSurfacesShape,
  nextShares: readonly WorkspaceSurfaces[],
  replacements: readonly {
    slot: number
    oldShare: WorkspaceSurfaces
    newShare: WorkspaceSurfaces
  }[],
  worktreeIds: ReadonlySet<string>
): AssembledSurfacesShape | null {
  const prevMeta = assembledMeta.get(previous)
  if (!prevMeta || !(previous.paneFacts instanceof WorkspacePartitionedMap)) {
    return null
  }
  let tabCount = prevMeta.tabCount
  let leafCount = prevMeta.leafCount
  const bucketReplacements = new Map<string, ReadonlyMap<string, MainPaneFacts>>()
  for (const { slot, oldShare, newShare } of replacements) {
    if (slot < 0 || slot >= prevMeta.shares.length) {
      return null
    }
    tabCount += newShare.tabs.length - oldShare.tabs.length
    leafCount += newShare.leaves.length - oldShare.leaves.length
    bucketReplacements.set(String(slot), new Map(newShare.paneFacts))
  }
  const paneFacts = previous.paneFacts.patchBuckets(bucketReplacements)
  const { boundLeaves, boundCountBySlot } = spliceBoundLeavesForSlots(
    prevMeta.boundLeaves,
    prevMeta.boundCountBySlot,
    replacements
  )
  return createAssembledSurfaces({
    shares: nextShares,
    worktreeIds,
    paneFacts,
    tabCount,
    leafCount,
    boundLeaves,
    boundCountBySlot
  })
}

/** Structurally-shared deletion of one or more workspace share slots. */
export function removeWorkspaceSurfacesStructural(
  previous: AssembledSurfacesShape,
  nextShares: readonly WorkspaceSurfaces[],
  deletions: readonly { slot: number; oldShare: WorkspaceSurfaces }[]
): AssembledSurfacesShape | null {
  const prevMeta = assembledMeta.get(previous)
  if (!prevMeta || !(previous.paneFacts instanceof WorkspacePartitionedMap)) {
    return null
  }
  const deletedSlots = new Set(deletions.map((deletion) => deletion.slot))
  const paneFacts = previous.paneFacts.removeSlots(deletedSlots)
  const worktreeIds = new Set(previous.worktreeIds)
  let removedTabsCount = 0
  let removedLeavesCount = 0
  let anyBoundRemoved = false
  for (const { slot, oldShare } of deletions) {
    worktreeIds.delete(oldShare.worktreeId)
    removedTabsCount += oldShare.tabs.length
    removedLeavesCount += oldShare.leaves.length
    if ((prevMeta.boundCountBySlot[slot] ?? 0) > 0) {
      anyBoundRemoved = true
    }
  }
  const { boundLeaves, boundCountBySlot } = removeBoundLeavesForSlots(
    prevMeta.boundLeaves,
    prevMeta.boundCountBySlot,
    deletedSlots,
    anyBoundRemoved
  )
  return createAssembledSurfaces({
    shares: nextShares,
    worktreeIds,
    paneFacts,
    tabCount: prevMeta.tabCount - removedTabsCount,
    leafCount: prevMeta.leafCount - removedLeavesCount,
    boundLeaves,
    boundCountBySlot
  })
}

/** Structurally-shared insertion of one or more workspace shares at pre-insertion slot offsets. */
export function insertWorkspaceSurfacesStructural(
  previous: AssembledSurfacesShape,
  nextShares: readonly WorkspaceSurfaces[],
  insertions: readonly { slot: number; newShare: WorkspaceSurfaces }[]
): AssembledSurfacesShape | null {
  const prevMeta = assembledMeta.get(previous)
  if (!prevMeta || !(previous.paneFacts instanceof WorkspacePartitionedMap)) {
    return null
  }
  const paneFacts = previous.paneFacts.insertSlots(
    insertions.map(({ slot, newShare }) => ({ slot, entries: newShare.paneFacts }))
  )
  const worktreeIds = new Set(previous.worktreeIds)
  let addedTabsCount = 0
  let addedLeavesCount = 0
  for (const { newShare } of insertions) {
    worktreeIds.add(newShare.worktreeId)
    addedTabsCount += newShare.tabs.length
    addedLeavesCount += newShare.leaves.length
  }
  const { boundLeaves, boundCountBySlot } = insertBoundLeavesForSlots(
    prevMeta.boundLeaves,
    prevMeta.boundCountBySlot,
    insertions
  )
  return createAssembledSurfaces({
    shares: nextShares,
    worktreeIds,
    paneFacts,
    tabCount: prevMeta.tabCount + addedTabsCount,
    leafCount: prevMeta.leafCount + addedLeavesCount,
    boundLeaves,
    boundCountBySlot
  })
}
