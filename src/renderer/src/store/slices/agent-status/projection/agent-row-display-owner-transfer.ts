import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { AgentListStatus } from '#shared/agent-status/presentation/agent-list-status'
import type { AgentChildren, Group, Placement } from './agent-row-display-model'
import { EMPTY_KEYS, sameKeys } from './agent-row-display-model'
import { KeyedDeadlines } from '#shared/collections/keyed-deadlines'

export type DisplayIndexTransferState = {
  ownerKeys: Map<string, readonly string[]>
  placements: Map<string, Placement>
  rootKeys: Map<string, readonly string[]>
  childrenKeys: Map<string, readonly string[]>
  descendants: Map<string, Map<AgentListStatus, number>>
  childrenOutput: Map<string, AgentChildren>
  groups: Map<string, Map<AgentListStatus, Group>>
  summaries: Map<string, readonly unknown[]>
  children: (key: string) => AgentChildren
}

export function adjustDisplayGroup(
  groups: Map<string, Map<AgentListStatus, Group>>,
  summaries: Map<string, readonly unknown[]>,
  key: string,
  placement: Placement,
  delta: 1 | -1
): void {
  let states = groups.get(placement.owner)
  if (!states) {
    groups.set(placement.owner, (states = new Map()))
  }
  let group = states.get(placement.state)
  if (!group) {
    states.set(placement.state, (group = new Map()))
  }
  const type = placement.agentType ?? 'unknown'
  let heap = group.get(type)
  if (!heap) {
    group.set(type, (heap = new KeyedDeadlines()))
  }
  if (delta === 1) {
    heap.set(key, placement.rank)
  } else {
    heap.delete(key)
  }
  if (!heap.size) {
    group.delete(type)
  }
  if (!group.size) {
    states.delete(placement.state)
  }
  if (!states.size) {
    groups.delete(placement.owner)
  }
  summaries.delete(placement.owner)
}

export function adjustDescendantCount(
  counts: Map<AgentListStatus, number>,
  state: AgentListStatus,
  delta: number
): void {
  const count = (counts.get(state) ?? 0) + delta
  if (count) {
    counts.set(state, count)
  } else {
    counts.delete(state)
  }
}

export function dedupeDisplayRows(
  rows: readonly DashboardAgentRow[]
): readonly DashboardAgentRow[] {
  if (rows.length < 2) {
    return rows
  }
  if (rows.length === 2) {
    return rows[0].paneKey === rows[1].paneKey ? [rows[0]] : rows
  }
  const seen = new Set<string>()
  for (let i = 0; i < rows.length; i += 1) {
    seen.add(rows[i].paneKey)
    if (seen.size === i) {
      const deduped = rows.slice(0, i)
      for (let j = i + 1; j < rows.length; j += 1) {
        const row = rows[j]
        if (!seen.has(row.paneKey)) {
          seen.add(row.paneKey)
          deduped.push(row)
        }
      }
      return deduped
    }
  }
  return rows
}

/** Takes `rows` away from the owners that show them now. Returns their former ancestors. */
export function detachStolenDisplayKeys(
  state: DisplayIndexTransferState,
  owner: string,
  rows: readonly DashboardAgentRow[],
  previousChildren: Map<string, AgentChildren>
): Set<string> | undefined {
  const stolenByOwner = findStolenKeys(state, owner, rows)
  if (!stolenByOwner) {
    return undefined
  }
  const affectedOtherKeys = new Set<string>()
  const visited = new Set<string>()
  for (const [otherOwner, stolen] of stolenByOwner) {
    rememberPreviousChildren(state, stolen, previousChildren, affectedOtherKeys)
    removeFromParents(state, stolen, visited)
    promoteLeftBehindChildren(state, otherOwner, stolen)
    for (const key of stolen) {
      state.placements.delete(key)
      state.childrenKeys.delete(key)
      state.descendants.delete(key)
      state.childrenOutput.delete(key)
    }
    updateRemainingOwnerKeys(state, otherOwner, stolen)
    state.summaries.delete(otherOwner)
  }
  return affectedOtherKeys
}

function findStolenKeys(
  state: DisplayIndexTransferState,
  owner: string,
  rows: readonly DashboardAgentRow[]
): Map<string, Set<string>> | undefined {
  let stolenByOwner: Map<string, Set<string>> | undefined
  for (let i = 0; i < rows.length; i += 1) {
    const key = rows[i].paneKey
    const existing = state.placements.get(key)
    if (existing && existing.owner !== owner) {
      if (!stolenByOwner) {
        stolenByOwner = new Map()
      }
      let stolen = stolenByOwner.get(existing.owner)
      if (!stolen) {
        stolenByOwner.set(existing.owner, (stolen = new Set()))
      }
      stolen.add(key)
    }
  }
  return stolenByOwner
}

/** Saves the children shown so far for the stolen rows and the ancestors they leave. */
function rememberPreviousChildren(
  state: DisplayIndexTransferState,
  stolen: ReadonlySet<string>,
  previousChildren: Map<string, AgentChildren>,
  affectedOtherKeys: Set<string>
): void {
  for (const key of stolen) {
    if (!previousChildren.has(key)) {
      previousChildren.set(key, state.children(key))
    }
    const placement = state.placements.get(key)!
    if (placement.parent && !stolen.has(placement.parent)) {
      for (
        let ancestor: string | undefined = placement.parent;
        ancestor && !stolen.has(ancestor) && !affectedOtherKeys.has(ancestor);
        ancestor = state.placements.get(ancestor)?.parent
      ) {
        affectedOtherKeys.add(ancestor)
        if (!previousChildren.has(ancestor)) {
          previousChildren.set(ancestor, state.children(ancestor))
        }
      }
    }
  }
}

function removeFromParents(
  state: DisplayIndexTransferState,
  stolen: ReadonlySet<string>,
  visited: Set<string>
): void {
  const prunedParents = new Set<string>()
  for (const key of stolen) {
    const placement = state.placements.get(key)!
    if (!placement.parent) {
      adjustDisplayGroup(state.groups, state.summaries, key, placement, -1)
    } else if (!stolen.has(placement.parent)) {
      const parent = placement.parent
      if (!prunedParents.has(parent)) {
        prunedParents.add(parent)
        pruneStolenChildren(state, parent, stolen)
      }
      subtractFromAncestors(state, key, placement.state, parent, stolen, visited)
    }
  }
}

function pruneStolenChildren(
  state: DisplayIndexTransferState,
  parent: string,
  stolen: ReadonlySet<string>
): void {
  const siblings = state.childrenKeys.get(parent)
  if (siblings) {
    const nextSiblings = siblings.filter((sibling) => !stolen.has(sibling))
    if (nextSiblings.length) {
      state.childrenKeys.set(parent, nextSiblings)
    } else {
      state.childrenKeys.delete(parent)
    }
  }
}

/** Ancestors stop counting the row and everything below it. */
function subtractFromAncestors(
  state: DisplayIndexTransferState,
  key: string,
  rowState: AgentListStatus,
  parent: string,
  stolen: ReadonlySet<string>,
  visited: Set<string>
): void {
  const keyDescendants = state.descendants.get(key)
  visited.clear()
  for (
    let ancestor: string | undefined = parent;
    ancestor && !stolen.has(ancestor) && !visited.has(ancestor);
    ancestor = state.placements.get(ancestor)?.parent
  ) {
    visited.add(ancestor)
    const counts = state.descendants.get(ancestor)
    if (counts) {
      adjustDescendantCount(counts, rowState, -1)
      if (keyDescendants) {
        for (const [dotState, count] of keyDescendants) {
          adjustDescendantCount(counts, dotState, -count)
        }
      }
    }
    state.childrenOutput.delete(ancestor)
  }
}

/** Children that stay with the other owner become its root rows. */
function promoteLeftBehindChildren(
  state: DisplayIndexTransferState,
  otherOwner: string,
  stolen: ReadonlySet<string>
): void {
  for (const key of stolen) {
    const children = state.childrenKeys.get(key)
    if (!children) {
      continue
    }
    for (const child of children) {
      if (stolen.has(child)) {
        continue
      }
      const childPlacement = state.placements.get(child)
      if (childPlacement && childPlacement.owner === otherOwner && childPlacement.parent === key) {
        const promoted: Placement = { ...childPlacement, parent: undefined }
        state.placements.set(child, promoted)
        adjustDisplayGroup(state.groups, state.summaries, child, promoted, 1)
      }
    }
  }
}

function updateRemainingOwnerKeys(
  state: DisplayIndexTransferState,
  otherOwner: string,
  stolen: ReadonlySet<string>
): void {
  const remainingKeys = (state.ownerKeys.get(otherOwner) ?? EMPTY_KEYS).filter(
    (key) => !stolen.has(key)
  )
  if (remainingKeys.length) {
    state.ownerKeys.set(otherOwner, remainingKeys)
    const nextRoots = remainingKeys.filter((key) => !state.placements.get(key)?.parent)
    const previousOtherRoots = state.rootKeys.get(otherOwner) ?? EMPTY_KEYS
    state.rootKeys.set(
      otherOwner,
      sameKeys(previousOtherRoots, nextRoots) ? previousOtherRoots : nextRoots
    )
  } else {
    state.ownerKeys.delete(otherOwner)
    state.rootKeys.delete(otherOwner)
    state.groups.delete(otherOwner)
  }
}
