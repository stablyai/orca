// Splice helpers for replacing or removing workspace shares in assembled TerminalSurfaceIndex output.

import type {
  RuntimeSyncedLeaf,
  RuntimeSyncedTab
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  removeWorkspaceSurfacesStructural,
  replaceWorkspaceSurfacesStructural
} from './terminal-surface-assembled'
import {
  assembleWorkspaceSurfaces,
  type MainPaneFacts,
  type WorkspaceSurfaces
} from './terminal-surface-workspaces'

export type AssembledSurfaces = {
  tabs: RuntimeSyncedTab[]
  leaves: RuntimeSyncedLeaf[]
  worktreeIds: ReadonlySet<string>
  paneFacts: ReadonlyMap<string, MainPaneFacts>
}

export type MainSurfacesDelta = {
  removedTabs: readonly RuntimeSyncedTab[]
  addedTabs: readonly RuntimeSyncedTab[]
  removedLeaves: readonly RuntimeSyncedLeaf[]
  addedLeaves: readonly RuntimeSyncedLeaf[]
  /** Single workspace id whose share was replaced without changing workspace membership; null otherwise. */
  changedWorktreeId?: string | null
}

const surfaceTokens = new WeakMap<AssembledSurfaces, symbol>()
const surfaceDeltas = new WeakMap<
  AssembledSurfaces,
  { fromToken: symbol; delta: MainSurfacesDelta }
>()

function recordSurfaceDelta(
  previous: AssembledSurfaces,
  next: AssembledSurfaces,
  delta: MainSurfacesDelta
): void {
  // Key predecessor identity by symbol so consecutive splices never pin older snapshots in a chain.
  let fromToken = surfaceTokens.get(previous)
  if (!fromToken) {
    fromToken = Symbol('assembled-surfaces')
    surfaceTokens.set(previous, fromToken)
  }
  surfaceDeltas.set(next, { fromToken, delta })
}

/** Exact tab/leaf diff between two consecutive incrementally spliced MainTerminalSurfaces snapshots. */
export function surfaceDeltaBetween(
  previous: AssembledSurfaces,
  next: AssembledSurfaces
): MainSurfacesDelta | null {
  const recorded = surfaceDeltas.get(next)
  const previousToken = recorded ? surfaceTokens.get(previous) : undefined
  return previousToken !== undefined && recorded!.fromToken === previousToken
    ? recorded!.delta
    : null
}

/** Splice one replaced workspace's share into the assembled surfaces without flattening untouched workspaces. */
export function replaceWorkspaceSurfaces(
  previous: AssembledSurfaces,
  previousShares: readonly WorkspaceSurfaces[],
  nextShares: readonly WorkspaceSurfaces[],
  slot: number,
  oldShare: WorkspaceSurfaces,
  newShare: WorkspaceSurfaces
): AssembledSurfaces {
  const worktreeIds =
    oldShare.worktreeId === newShare.worktreeId
      ? previous.worktreeIds
      : new Set(nextShares.map((share) => share.worktreeId))
  const delta: MainSurfacesDelta = {
    removedTabs: oldShare.tabs,
    addedTabs: newShare.tabs,
    removedLeaves: oldShare.leaves,
    addedLeaves: newShare.leaves,
    changedWorktreeId: oldShare.worktreeId === newShare.worktreeId ? newShare.worktreeId : null
  }
  const structural = replaceWorkspaceSurfacesStructural(
    previous,
    nextShares,
    slot,
    oldShare,
    newShare,
    worktreeIds
  )
  if (structural) {
    recordSurfaceDelta(previous, structural, delta)
    return structural
  }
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
  const paneFacts = new Map<string, MainPaneFacts>(samePaneKeys ? previous.paneFacts : undefined)
  for (const share of samePaneKeys ? [newShare] : nextShares) {
    for (const [paneKey, facts] of share.paneFacts) {
      paneFacts.set(paneKey, facts)
    }
  }
  const next: AssembledSurfaces = { tabs, leaves, worktreeIds, paneFacts }
  recordSurfaceDelta(previous, next, delta)
  return next
}

/** Remove one or more deleted workspaces' shares from the assembled surfaces without re-flattening untouched paneFacts. */
export function removeWorkspaceSurfaces(
  previous: AssembledSurfaces,
  previousShares: readonly WorkspaceSurfaces[],
  nextShares: readonly WorkspaceSurfaces[],
  deletions: readonly { slot: number; oldShare: WorkspaceSurfaces }[]
): AssembledSurfaces {
  const delta: MainSurfacesDelta = {
    removedTabs: deletions.flatMap(({ oldShare }) => oldShare.tabs),
    addedTabs: [],
    removedLeaves: deletions.flatMap(({ oldShare }) => oldShare.leaves),
    addedLeaves: [],
    changedWorktreeId: null
  }
  const structural = removeWorkspaceSurfacesStructural(previous, nextShares, deletions)
  if (structural) {
    recordSurfaceDelta(previous, structural, delta)
    return structural
  }
  let anyTabsOrLeaves = false
  let anyPaneFacts = false
  for (const { oldShare } of deletions) {
    if (oldShare.tabs.length > 0 || oldShare.leaves.length > 0) {
      anyTabsOrLeaves = true
    }
    if (oldShare.paneFacts.length > 0) {
      anyPaneFacts = true
    }
  }
  let tabs = previous.tabs
  let leaves = previous.leaves
  if (anyTabsOrLeaves) {
    if (deletions.length === 1) {
      const { slot, oldShare } = deletions[0]!
      let tabOffset = 0
      let leafOffset = 0
      for (let i = 0; i < slot; i++) {
        tabOffset += previousShares[i]!.tabs.length
        leafOffset += previousShares[i]!.leaves.length
      }
      tabs = [
        ...previous.tabs.slice(0, tabOffset),
        ...previous.tabs.slice(tabOffset + oldShare.tabs.length)
      ]
      leaves = [
        ...previous.leaves.slice(0, leafOffset),
        ...previous.leaves.slice(leafOffset + oldShare.leaves.length)
      ]
    } else {
      tabs = nextShares.flatMap((share) => share.tabs)
      leaves = nextShares.flatMap((share) => share.leaves)
    }
  }
  let paneFacts: ReadonlyMap<string, MainPaneFacts> = previous.paneFacts
  if (anyPaneFacts) {
    const nextPaneFacts = new Map(previous.paneFacts)
    for (const { oldShare } of deletions) {
      for (const [paneKey] of oldShare.paneFacts) {
        nextPaneFacts.delete(paneKey)
      }
    }
    paneFacts = nextPaneFacts
  }
  const worktreeIds = new Set(previous.worktreeIds)
  for (const { oldShare } of deletions) {
    worktreeIds.delete(oldShare.worktreeId)
  }
  const next: AssembledSurfaces = { tabs, leaves, worktreeIds, paneFacts }
  recordSurfaceDelta(previous, next, delta)
  return next
}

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
}): {
  current: AssembledSurfaces
  assembledFrom: readonly WorkspaceSurfaces[]
  shareIndexByKey: Map<string, number>
  spillIndexByKey: Map<string, number>
} {
  const { current, assembledFrom, shareIndexByKey, spillIndexByKey, replaced, ownedDeletions } =
    args
  if (ownedDeletions.length === 0) {
    const nextShares = [...assembledFrom]
    for (const { slot, newShare } of replaced) {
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
    return { current: nextCurrent, assembledFrom: nextShares, shareIndexByKey, spillIndexByKey }
  }
  const deletedSlots = new Set(ownedDeletions.map((deletion) => deletion.slot))
  const replacedBySlot = new Map(replaced.map((item) => [item.slot, item.newShare]))
  const nextShares: WorkspaceSurfaces[] = []
  const nextShareIndexByKey = new Map<string, number>()
  for (const [key, oldSlot] of shareIndexByKey) {
    if (deletedSlots.has(oldSlot)) {
      continue
    }
    nextShareIndexByKey.set(key, nextShares.length)
    nextShares.push(replacedBySlot.get(oldSlot) ?? assembledFrom[oldSlot]!)
  }
  // Preserve trailing spilled runtime shares appended after all owned workspace slots.
  for (let slot = shareIndexByKey.size; slot < assembledFrom.length; slot++) {
    nextShares.push(replacedBySlot.get(slot) ?? assembledFrom[slot]!)
  }
  const nextSpillIndexByKey = new Map<string, number>()
  const shift = ownedDeletions.length
  for (const [spillKey, oldSlot] of spillIndexByKey) {
    nextSpillIndexByKey.set(spillKey, oldSlot - shift)
  }
  const nextCurrent =
    replaced.length === 0
      ? removeWorkspaceSurfaces(current, assembledFrom, nextShares, ownedDeletions)
      : assembleWorkspaceSurfaces(nextShares)
  return {
    current: nextCurrent,
    assembledFrom: nextShares,
    shareIndexByKey: nextShareIndexByKey,
    spillIndexByKey: nextSpillIndexByKey
  }
}
