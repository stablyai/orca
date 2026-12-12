// Planning helpers for assembling incremental share replacements, deletions, and additions.

import type {
  RuntimeSyncedLeaf,
  RuntimeSyncedTab
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { assembleWorkspaceSurfaces, type WorkspaceSurfaces } from './terminal-surface-workspaces'
import {
  insertWorkspaceSurfaces,
  recordSurfaceDelta,
  removeWorkspaceSurfaces,
  replaceWorkspaceSurfaces,
  type AssembledSurfaces
} from './terminal-surface-splice'
import { replaceWorkspaceSurfacesStructural } from './terminal-surface-assembled'

export function shareMatchesHeldTabOrPty(
  share: WorkspaceSurfaces,
  tabIds: ReadonlySet<string>,
  ptyIds: ReadonlySet<string>
): boolean {
  if (tabIds.size === 0 && ptyIds.size === 0) {
    return false
  }
  return (
    share.tabs.some((tab) => tabIds.has(tab.tabId)) ||
    share.leaves.some((leaf) => Boolean(leaf.ptyId) && ptyIds.has(leaf.ptyId!))
  )
}

export function removedMatchingHeldTabOrPty(
  oldShare: WorkspaceSurfaces,
  newShare: WorkspaceSurfaces,
  tabIds: ReadonlySet<string>,
  ptyIds: ReadonlySet<string>
): boolean {
  if (tabIds.size === 0 && ptyIds.size === 0) {
    return false
  }
  const nextTabIds = new Set(newShare.tabs.map((tab) => tab.tabId))
  if (oldShare.tabs.some((tab) => tabIds.has(tab.tabId) && !nextTabIds.has(tab.tabId))) {
    return true
  }
  const nextPtyIds = new Set<string>()
  for (const leaf of newShare.leaves) {
    if (leaf.ptyId) {
      nextPtyIds.add(leaf.ptyId)
    }
  }
  return oldShare.leaves.some(
    (leaf) => Boolean(leaf.ptyId) && ptyIds.has(leaf.ptyId!) && !nextPtyIds.has(leaf.ptyId!)
  )
}

export function addedMatchingPty(
  oldShare: WorkspaceSurfaces,
  newShare: WorkspaceSurfaces,
  ptyIds: ReadonlySet<string>
): boolean {
  if (ptyIds.size === 0) {
    return false
  }
  const prevPtyIds = new Set<string>()
  for (const leaf of oldShare.leaves) {
    if (leaf.ptyId) {
      prevPtyIds.add(leaf.ptyId)
    }
  }
  return newShare.leaves.some(
    (leaf) => Boolean(leaf.ptyId) && ptyIds.has(leaf.ptyId!) && !prevPtyIds.has(leaf.ptyId!)
  )
}

export function buildNextAssembledShares(args: {
  current: AssembledSurfaces
  assembledFrom: readonly WorkspaceSurfaces[]
  shareIndexByKey: Map<string, number>
  spillIndexByKey: Map<string, number>
  replaced: readonly { slot: number; oldShare: WorkspaceSurfaces; newShare: WorkspaceSurfaces }[]
  ownedDeletions: readonly { slot: number; oldShare: WorkspaceSurfaces }[]
  ownedAdditions?: readonly { key: string; insertSlot: number; newShare: WorkspaceSurfaces }[]
}): {
  current: AssembledSurfaces
  assembledFrom: readonly WorkspaceSurfaces[]
  shareIndexByKey: Map<string, number>
  spillIndexByKey: Map<string, number>
} {
  const {
    current,
    assembledFrom,
    shareIndexByKey,
    spillIndexByKey,
    replaced,
    ownedDeletions,
    ownedAdditions = []
  } = args
  if (ownedDeletions.length === 0 && ownedAdditions.length === 0) {
    if (replaced.length === 0) {
      return { current, assembledFrom, shareIndexByKey, spillIndexByKey }
    }
    const nextShares = [...assembledFrom]
    for (const { slot, newShare } of replaced) {
      nextShares[slot] = newShare
    }
    if (replaced.length === 1) {
      const nextCurrent = replaceWorkspaceSurfaces(
        current,
        assembledFrom,
        nextShares,
        replaced[0]!.slot,
        replaced[0]!.oldShare,
        replaced[0]!.newShare
      )
      return { current: nextCurrent, assembledFrom: nextShares, shareIndexByKey, spillIndexByKey }
    }
    const sameWorktrees = replaced.every(
      ({ oldShare, newShare }) => oldShare.worktreeId === newShare.worktreeId
    )
    const worktreeIds = sameWorktrees
      ? current.worktreeIds
      : new Set(nextShares.map((share) => share.worktreeId))
    let structural: AssembledSurfaces | null = current
    for (const { slot, oldShare, newShare } of replaced) {
      structural = replaceWorkspaceSurfacesStructural(
        structural,
        nextShares,
        slot,
        oldShare,
        newShare,
        worktreeIds
      )
      if (!structural) {
        break
      }
    }
    const nextCurrent = structural ?? assembleWorkspaceSurfaces(nextShares)
    const removedTabs: RuntimeSyncedTab[] = []
    const addedTabs: RuntimeSyncedTab[] = []
    const removedLeaves: RuntimeSyncedLeaf[] = []
    const addedLeaves: RuntimeSyncedLeaf[] = []
    for (const { oldShare, newShare } of replaced) {
      removedTabs.push(...oldShare.tabs)
      addedTabs.push(...newShare.tabs)
      removedLeaves.push(...oldShare.leaves)
      addedLeaves.push(...newShare.leaves)
    }
    recordSurfaceDelta(current, nextCurrent, {
      removedTabs,
      addedTabs,
      removedLeaves,
      addedLeaves,
      changedWorktreeId: null
    })
    return { current: nextCurrent, assembledFrom: nextShares, shareIndexByKey, spillIndexByKey }
  }
  const deletedSlots = new Set(ownedDeletions.map((deletion) => deletion.slot))
  const replacedBySlot = new Map(replaced.map((item) => [item.slot, item.newShare]))
  const additionsBySlot = new Map<number, { key: string; newShare: WorkspaceSurfaces }[]>()
  for (const addition of ownedAdditions) {
    const list = additionsBySlot.get(addition.insertSlot)
    if (list) {
      list.push({ key: addition.key, newShare: addition.newShare })
    } else {
      additionsBySlot.set(addition.insertSlot, [{ key: addition.key, newShare: addition.newShare }])
    }
  }
  const nextShares: WorkspaceSurfaces[] = []
  const nextShareIndexByKey = new Map<string, number>()
  const ownedSize = shareIndexByKey.size
  for (const [key, oldSlot] of shareIndexByKey) {
    const insertedBefore = additionsBySlot.get(oldSlot)
    if (insertedBefore) {
      for (const item of insertedBefore) {
        nextShareIndexByKey.set(item.key, nextShares.length)
        nextShares.push(item.newShare)
      }
      additionsBySlot.delete(oldSlot)
    }
    if (deletedSlots.has(oldSlot)) {
      continue
    }
    nextShareIndexByKey.set(key, nextShares.length)
    nextShares.push(replacedBySlot.get(oldSlot) ?? assembledFrom[oldSlot]!)
  }
  const insertedAtEnd = additionsBySlot.get(ownedSize)
  if (insertedAtEnd) {
    for (const item of insertedAtEnd) {
      nextShareIndexByKey.set(item.key, nextShares.length)
      nextShares.push(item.newShare)
    }
    additionsBySlot.delete(ownedSize)
  }
  // Preserve trailing spilled runtime shares appended after all owned workspace slots.
  for (let slot = ownedSize; slot < assembledFrom.length; slot++) {
    nextShares.push(replacedBySlot.get(slot) ?? assembledFrom[slot]!)
  }
  const nextSpillIndexByKey = new Map<string, number>()
  const shift = ownedAdditions.length - ownedDeletions.length
  for (const [spillKey, oldSlot] of spillIndexByKey) {
    nextSpillIndexByKey.set(spillKey, oldSlot + shift)
  }
  let nextCurrent: AssembledSurfaces
  if (replaced.length === 0 && ownedAdditions.length === 0) {
    nextCurrent = removeWorkspaceSurfaces(current, assembledFrom, nextShares, ownedDeletions)
  } else if (replaced.length === 0 && ownedDeletions.length === 0) {
    nextCurrent = insertWorkspaceSurfaces(
      current,
      nextShares,
      ownedAdditions.map(({ insertSlot, newShare }) => ({ slot: insertSlot, newShare }))
    )
  } else {
    nextCurrent = assembleWorkspaceSurfaces(nextShares)
    const removedTabs: RuntimeSyncedTab[] = []
    const addedTabs: RuntimeSyncedTab[] = []
    const removedLeaves: RuntimeSyncedLeaf[] = []
    const addedLeaves: RuntimeSyncedLeaf[] = []
    for (const { oldShare } of ownedDeletions) {
      removedTabs.push(...oldShare.tabs)
      removedLeaves.push(...oldShare.leaves)
    }
    for (const { oldShare, newShare } of replaced) {
      removedTabs.push(...oldShare.tabs)
      addedTabs.push(...newShare.tabs)
      removedLeaves.push(...oldShare.leaves)
      addedLeaves.push(...newShare.leaves)
    }
    for (const { newShare } of ownedAdditions) {
      addedTabs.push(...newShare.tabs)
      addedLeaves.push(...newShare.leaves)
    }
    recordSurfaceDelta(current, nextCurrent, {
      removedTabs,
      addedTabs,
      removedLeaves,
      addedLeaves,
      changedWorktreeId: null
    })
  }
  return {
    current: nextCurrent,
    assembledFrom: nextShares,
    shareIndexByKey: nextShareIndexByKey,
    spillIndexByKey: nextSpillIndexByKey
  }
}
