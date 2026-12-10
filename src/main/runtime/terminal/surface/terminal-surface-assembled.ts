// Structurally-shared assembly metadata for MainTerminalSurfaces: lazy flat arrays, O(1) leaf/tab
// counts, incremental bound-leaf list, and O(1) pane lookup backed by per-workspace shares.

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type {
  RuntimeSyncedLeaf,
  RuntimeSyncedTab
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  WorkspacePartitionedMap,
  type WorkspaceMapBucket
} from '../identity/workspace-partitioned-map'
import type { MainPaneFacts, WorkspaceSurfaces } from './terminal-surface-workspaces'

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
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return {
      tabs: shares.flatMap((share) => share.tabs),
      leaves: shares.flatMap((share) => share.leaves),
      worktreeIds: new Set(shares.map((share) => share.worktreeId)),
      paneFacts: new Map(shares.flatMap((share) => share.paneFacts))
    }
  }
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
  const prevMeta = ORCA_LAYOUT_OWNER_IS_MAIN ? assembledMeta.get(previous) : undefined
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

/** Structurally-shared deletion of one or more workspace share slots. */
export function removeWorkspaceSurfacesStructural(
  previous: AssembledSurfacesShape,
  nextShares: readonly WorkspaceSurfaces[],
  deletions: readonly { slot: number; oldShare: WorkspaceSurfaces }[]
): AssembledSurfacesShape | null {
  const prevMeta = ORCA_LAYOUT_OWNER_IS_MAIN ? assembledMeta.get(previous) : undefined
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
  const boundCountBySlot: number[] = []
  let boundLeaves: readonly RuntimeSyncedLeaf[] = prevMeta.boundLeaves
  if (anyBoundRemoved) {
    const nextBoundLeaves: RuntimeSyncedLeaf[] = []
    let offset = 0
    for (let slot = 0; slot < prevMeta.boundCountBySlot.length; slot++) {
      const count = prevMeta.boundCountBySlot[slot]!
      if (!deletedSlots.has(slot)) {
        boundCountBySlot.push(count)
        for (let i = 0; i < count; i++) {
          nextBoundLeaves.push(prevMeta.boundLeaves[offset + i]!)
        }
      }
      offset += count
    }
    boundLeaves = nextBoundLeaves
  } else {
    for (let slot = 0; slot < prevMeta.boundCountBySlot.length; slot++) {
      if (!deletedSlots.has(slot)) {
        boundCountBySlot.push(prevMeta.boundCountBySlot[slot]!)
      }
    }
  }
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

function spliceBoundLeavesForSlot(
  prevBoundLeaves: readonly RuntimeSyncedLeaf[],
  prevBoundCountBySlot: readonly number[],
  slot: number,
  newShareLeaves: readonly RuntimeSyncedLeaf[]
): { boundLeaves: readonly RuntimeSyncedLeaf[]; boundCountBySlot: readonly number[] } {
  const newSlotBound: RuntimeSyncedLeaf[] = []
  for (let i = 0; i < newShareLeaves.length; i++) {
    const leaf = newShareLeaves[i]!
    if (leaf.ptyId !== null) {
      newSlotBound.push(leaf)
    }
  }
  const oldSlotBoundCount = prevBoundCountBySlot[slot] ?? 0
  if (oldSlotBoundCount === 0 && newSlotBound.length === 0) {
    return { boundLeaves: prevBoundLeaves, boundCountBySlot: prevBoundCountBySlot }
  }
  let boundOffset = 0
  for (let i = 0; i < slot; i++) {
    boundOffset += prevBoundCountBySlot[i]!
  }
  const boundLeaves = [
    ...prevBoundLeaves.slice(0, boundOffset),
    ...newSlotBound,
    ...prevBoundLeaves.slice(boundOffset + oldSlotBoundCount)
  ]
  const boundCountBySlot = [...prevBoundCountBySlot]
  boundCountBySlot[slot] = newSlotBound.length
  return { boundLeaves, boundCountBySlot }
}
