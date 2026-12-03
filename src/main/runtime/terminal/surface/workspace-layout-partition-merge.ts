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

/** Records how a partial reload derived a partition read from the previous one. */
export type PartialReloadDelta = {
  previous: LoadedWorkspaceLayoutRead
  keys: readonly string[]
  moved: boolean
}

const partialReloadDeltas = new WeakMap<LoadedWorkspaceLayoutRead, PartialReloadDelta>()

export function partialReloadDeltaOf(
  loaded: LoadedWorkspaceLayoutRead
): PartialReloadDelta | undefined {
  return partialReloadDeltas.get(loaded)
}

export function recordPartialReloadDelta(
  loaded: LoadedWorkspaceLayoutRead,
  delta: PartialReloadDelta
): void {
  partialReloadDeltas.set(loaded, delta)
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
  const view = {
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
      workspaces[key] = part.layout.workspaces[key]!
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
