// Incremental bound-leaf array helpers for structurally shared MainTerminalSurfaces.

import type { RuntimeSyncedLeaf } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSurfaces } from './terminal-surface-workspaces'

export function spliceBoundLeavesForSlot(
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

export function spliceBoundLeavesForSlots(
  prevBoundLeaves: readonly RuntimeSyncedLeaf[],
  prevBoundCountBySlot: readonly number[],
  replacements: readonly { slot: number; newShare: WorkspaceSurfaces }[]
): { boundLeaves: readonly RuntimeSyncedLeaf[]; boundCountBySlot: readonly number[] } {
  let anyBoundChanged = false
  const bySlot = new Map<number, RuntimeSyncedLeaf[]>()
  for (const { slot, newShare } of replacements) {
    const bound: RuntimeSyncedLeaf[] = []
    for (let i = 0; i < newShare.leaves.length; i++) {
      const leaf = newShare.leaves[i]!
      if (leaf.ptyId !== null) {
        bound.push(leaf)
      }
    }
    if ((prevBoundCountBySlot[slot] ?? 0) > 0 || bound.length > 0) {
      anyBoundChanged = true
    }
    bySlot.set(slot, bound)
  }
  if (!anyBoundChanged) {
    return { boundLeaves: prevBoundLeaves, boundCountBySlot: prevBoundCountBySlot }
  }
  const boundCountBySlot = [...prevBoundCountBySlot]
  const boundLeaves: RuntimeSyncedLeaf[] = []
  let offset = 0
  for (let slot = 0; slot < prevBoundCountBySlot.length; slot++) {
    const prevCount = prevBoundCountBySlot[slot]!
    const replacedBound = bySlot.get(slot)
    if (replacedBound !== undefined) {
      boundCountBySlot[slot] = replacedBound.length
      for (let i = 0; i < replacedBound.length; i++) {
        boundLeaves.push(replacedBound[i]!)
      }
    } else {
      for (let i = 0; i < prevCount; i++) {
        boundLeaves.push(prevBoundLeaves[offset + i]!)
      }
    }
    offset += prevCount
  }
  return { boundLeaves, boundCountBySlot }
}

export function removeBoundLeavesForSlots(
  prevBoundLeaves: readonly RuntimeSyncedLeaf[],
  prevBoundCountBySlot: readonly number[],
  deletedSlots: ReadonlySet<number>,
  anyBoundRemoved: boolean
): { boundLeaves: readonly RuntimeSyncedLeaf[]; boundCountBySlot: readonly number[] } {
  const boundCountBySlot: number[] = []
  if (!anyBoundRemoved) {
    for (let slot = 0; slot < prevBoundCountBySlot.length; slot++) {
      if (!deletedSlots.has(slot)) {
        boundCountBySlot.push(prevBoundCountBySlot[slot]!)
      }
    }
    return { boundLeaves: prevBoundLeaves, boundCountBySlot }
  }
  const boundLeaves: RuntimeSyncedLeaf[] = []
  let offset = 0
  for (let slot = 0; slot < prevBoundCountBySlot.length; slot++) {
    const count = prevBoundCountBySlot[slot]!
    if (!deletedSlots.has(slot)) {
      boundCountBySlot.push(count)
      for (let i = 0; i < count; i++) {
        boundLeaves.push(prevBoundLeaves[offset + i]!)
      }
    }
    offset += count
  }
  return { boundLeaves, boundCountBySlot }
}

export function insertBoundLeavesForSlots(
  prevBoundLeaves: readonly RuntimeSyncedLeaf[],
  prevBoundCountBySlot: readonly number[],
  insertions: readonly { slot: number; newShare: WorkspaceSurfaces }[]
): { boundLeaves: readonly RuntimeSyncedLeaf[]; boundCountBySlot: readonly number[] } {
  let anyBoundAdded = false
  const bySlot = new Map<number, RuntimeSyncedLeaf[][]>()
  for (const { slot, newShare } of insertions) {
    const bound: RuntimeSyncedLeaf[] = []
    for (let i = 0; i < newShare.leaves.length; i++) {
      const leaf = newShare.leaves[i]!
      if (leaf.ptyId !== null) {
        bound.push(leaf)
      }
    }
    if (bound.length > 0) {
      anyBoundAdded = true
    }
    const list = bySlot.get(slot)
    if (list) {
      list.push(bound)
    } else {
      bySlot.set(slot, [bound])
    }
  }
  const boundCountBySlot: number[] = []
  if (!anyBoundAdded) {
    for (let slot = 0; slot <= prevBoundCountBySlot.length; slot++) {
      const added = bySlot.get(slot)
      if (added) {
        for (let i = 0; i < added.length; i++) {
          boundCountBySlot.push(0)
        }
      }
      if (slot < prevBoundCountBySlot.length) {
        boundCountBySlot.push(prevBoundCountBySlot[slot]!)
      }
    }
    return { boundLeaves: prevBoundLeaves, boundCountBySlot }
  }
  const boundLeaves: RuntimeSyncedLeaf[] = []
  let offset = 0
  for (let slot = 0; slot <= prevBoundCountBySlot.length; slot++) {
    const added = bySlot.get(slot)
    if (added) {
      for (const bound of added) {
        boundCountBySlot.push(bound.length)
        for (let i = 0; i < bound.length; i++) {
          boundLeaves.push(bound[i]!)
        }
      }
    }
    if (slot < prevBoundCountBySlot.length) {
      const count = prevBoundCountBySlot[slot]!
      boundCountBySlot.push(count)
      for (let i = 0; i < count; i++) {
        boundLeaves.push(prevBoundLeaves[offset + i]!)
      }
      offset += count
    }
  }
  return { boundLeaves, boundCountBySlot }
}
