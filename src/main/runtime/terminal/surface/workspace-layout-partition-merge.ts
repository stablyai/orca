// Merge a partial partition reload into the previous LoadedWorkspaceLayoutRead while reusing untouched workspaces and beside maps.

import type { ReverseIndexedMap } from '../../../../shared/collections/reverse-indexed-map'
import { structuralValuesEqual } from '../../../../shared/collections/structural-value-equality'
import { pickStoredFields } from '../../../../shared/workspace-layout/persistence/stored-record-fields'
import { VIEW_SESSION_FIELDS } from '../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import { followSubsumedTabSelections } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import {
  sharedLeafOf,
  sharedRowOf
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import type {
  LoadedWorkspaceLayout,
  LoadedWorkspaceLayoutRead
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

export const MAX_PARTIAL_RELOAD_DELTA_CHAIN = 64

type PartitionDeltaLog = {
  nextRevision: number
  entries: { revision: number; keys: readonly string[]; moved: boolean }[]
}

/** Per-read lineage handle: holds only bounded string-key entries and never retains earlier partition reads. */
const partitionReadRevisions = new WeakMap<
  LoadedWorkspaceLayoutRead,
  { log: PartitionDeltaLog; revision: number }
>()

export function recordPartialReloadDelta(
  loaded: LoadedWorkspaceLayoutRead,
  delta: { previous: LoadedWorkspaceLayoutRead; keys: readonly string[]; moved: boolean }
): void {
  const prevInfo = partitionReadRevisions.get(delta.previous)
  if (prevInfo && prevInfo.revision === prevInfo.log.nextRevision) {
    const revision = ++prevInfo.log.nextRevision
    prevInfo.log.entries.push({ revision, keys: delta.keys, moved: delta.moved })
    if (prevInfo.log.entries.length > MAX_PARTIAL_RELOAD_DELTA_CHAIN) {
      prevInfo.log.entries.shift()
    }
    partitionReadRevisions.set(loaded, { log: prevInfo.log, revision })
    return
  }
  const log: PartitionDeltaLog = {
    nextRevision: 1,
    entries: [{ revision: 1, keys: delta.keys, moved: delta.moved }]
  }
  partitionReadRevisions.set(delta.previous, { log, revision: 0 })
  partitionReadRevisions.set(loaded, { log, revision: 1 })
}

/** Collect keys partially reloaded between `previous` and `current`; null on move (unless `allowMoved`), fork, whole reload, or cap overflow. */
export function partialReloadKeysBetween(
  previous: LoadedWorkspaceLayoutRead,
  current: LoadedWorkspaceLayoutRead,
  options?: { allowMoved?: boolean }
): Set<string> | null {
  if (previous === current) {
    return new Set()
  }
  const prevInfo = partitionReadRevisions.get(previous)
  const currInfo = partitionReadRevisions.get(current)
  if (
    !prevInfo ||
    !currInfo ||
    prevInfo.log !== currInfo.log ||
    currInfo.revision <= prevInfo.revision
  ) {
    return null
  }
  const { entries } = currInfo.log
  if (
    entries.length === 0 ||
    currInfo.revision - prevInfo.revision > MAX_PARTIAL_RELOAD_DELTA_CHAIN ||
    entries[0]!.revision > prevInfo.revision + 1
  ) {
    return null
  }
  const allowMoved = options?.allowMoved === true
  const keys = new Set<string>()
  for (const entry of entries) {
    if (entry.revision <= prevInfo.revision) {
      continue
    }
    if (entry.revision > currInfo.revision) {
      break
    }
    if (entry.moved && !allowMoved) {
      return null
    }
    for (const key of entry.keys) {
      keys.add(key)
    }
  }
  return keys
}

export function partialReloadDeltaLogSize(loaded: LoadedWorkspaceLayoutRead): number {
  return partitionReadRevisions.get(loaded)?.log.entries.length ?? 0
}

export function collectSubsumed(
  subsumedElsewhere: ReadonlyMap<string, string>,
  subsumedByKey: ReadonlyMap<string, ReadonlyMap<string, string>>
): Map<string, string> | null {
  if (subsumedElsewhere.size === 0 && subsumedByKey.size === 0) {
    return null
  }
  const merged = new Map(subsumedElsewhere)
  for (const entries of subsumedByKey.values()) {
    entries.forEach((canonical, tabId) => merged.set(tabId, canonical))
  }
  return merged
}

function patchBesideRecord<T>(
  previous: Record<string, T>,
  removedKeys: readonly string[],
  added: Record<string, T>
): Record<string, T> {
  const addedEntries = Object.entries(added)
  const hasRemoved = removedKeys.some((key) => Object.hasOwn(previous, key))
  if (!hasRemoved && addedEntries.length === 0) {
    return previous
  }
  // Avoid copying a large partition map when reloaded keys kept identical beside values.
  if (
    addedEntries.length > 0 &&
    removedKeys.every((key) => !Object.hasOwn(previous, key) || Object.hasOwn(added, key)) &&
    addedEntries.every(
      ([key, value]) => Object.hasOwn(previous, key) && structuralValuesEqual(previous[key], value)
    )
  ) {
    return previous
  }
  const next = { ...previous }
  for (const key of removedKeys) {
    delete next[key]
  }
  for (const [key, value] of addedEntries) {
    Object.defineProperty(next, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true
    })
  }
  return next
}

export type PartitionMergeSlice = {
  workspaces: Readonly<Record<string, LoadedWorkspaceLayout['layout']['workspaces'][string]>>
  desktopView: Pick<
    LoadedWorkspaceLayout['desktopView'],
    'groups' | 'lastFocusedAt' | 'panes' | 'editorDrafts'
  >
  facts: Pick<
    LoadedWorkspaceLayout['facts'],
    'tabLabels' | 'terminalRows' | 'scrollback' | 'browserTabs'
  >
}

/** Swap the reloaded workspaces' entries into copies; untouched workspaces and untouched beside maps keep their objects. */
export function mergeReloadedPartition(
  previous: LoadedWorkspaceLayoutRead,
  part: LoadedWorkspaceLayout,
  session: WorkspaceSessionState,
  keys: readonly string[],
  previousRefs: ReverseIndexedMap<string, ReadonlySet<string>, string>,
  /** Set when a reloaded workspace may have moved: the workspaces then follow partition order. */
  rank: ReadonlyMap<string, number> | null,
  allSubsumed: ReadonlyMap<string, string> | null
): LoadedWorkspaceLayoutRead {
  const removedRows: string[] = []
  const removedLeaves: string[] = []
  for (const key of keys) {
    for (const ref of previousRefs.get(key) ?? []) {
      const row = sharedRowOf(ref)
      const leaf = sharedLeafOf(ref)
      if (row !== null) {
        removedRows.push(row)
      } else if (leaf !== null) {
        removedLeaves.push(leaf)
      }
    }
  }
  return mergePartitionSlice(
    previous,
    { workspaces: part.layout.workspaces, desktopView: part.desktopView, facts: part.facts },
    session,
    keys,
    removedRows,
    removedLeaves,
    rank,
    allSubsumed
  )
}

/** Merge a coalesced partial slice into `previous`, using pre-collected removed row/leaf ids from `previous`. */
export function mergePartitionSlice(
  previous: LoadedWorkspaceLayoutRead,
  part: PartitionMergeSlice,
  session: WorkspaceSessionState,
  keys: readonly string[],
  removedRows: readonly string[],
  removedLeaves: readonly string[],
  rank: ReadonlyMap<string, number> | null,
  allSubsumed: ReadonlyMap<string, string> | null
): LoadedWorkspaceLayoutRead {
  const view = {
    // Borrows the Store's read-only view maps directly; partition readers must not mutate desktopView.
    ...pickStoredFields(session, VIEW_SESSION_FIELDS),
    activeRepoId: session.activeRepoId,
    activeWorktreeId: session.activeWorktreeId,
    activeTabId: session.activeTabId,
    groups: patchBesideRecord(previous.desktopView.groups, keys, part.desktopView.groups),
    lastFocusedAt: patchBesideRecord(
      previous.desktopView.lastFocusedAt,
      keys,
      part.desktopView.lastFocusedAt
    ),
    panes: patchBesideRecord(previous.desktopView.panes, removedRows, part.desktopView.panes),
    editorDrafts: patchBesideRecord(
      previous.desktopView.editorDrafts,
      keys,
      part.desktopView.editorDrafts
    )
  }
  if (allSubsumed) {
    followSubsumedTabSelections(view, allSubsumed)
  }
  const facts = {
    tabLabels: patchBesideRecord(previous.facts.tabLabels, keys, part.facts.tabLabels),
    terminalRows: patchBesideRecord(
      previous.facts.terminalRows,
      removedRows,
      part.facts.terminalRows
    ),
    scrollback: patchBesideRecord(previous.facts.scrollback, removedLeaves, part.facts.scrollback),
    browserTabs: patchBesideRecord(previous.facts.browserTabs, keys, part.facts.browserTabs)
  }
  let workspaces = previous.layout.workspaces
  if (keys.length > 0) {
    workspaces = { ...previous.layout.workspaces }
    for (const key of keys) {
      const nextWorkspace = part.workspaces[key]
      if (nextWorkspace) {
        workspaces[key] = nextWorkspace
      } else {
        delete workspaces[key]
      }
    }
  }
  const ordered = rank
    ? Object.fromEntries(
        // A lone chooser's workspace has no saved rank: it stays after the saved ones, as a whole load puts it.
        Object.entries(workspaces).sort(
          ([left], [right]) =>
            (rank.get(left) ?? Number.MAX_SAFE_INTEGER) -
            (rank.get(right) ?? Number.MAX_SAFE_INTEGER)
        )
      )
    : workspaces
  return {
    layout: { hostId: previous.layout.hostId, workspaces: ordered },
    desktopView: view,
    facts
  }
}
