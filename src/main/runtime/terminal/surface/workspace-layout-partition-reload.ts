// Reload only the workspaces a write reported, plus every workspace sharing a Loader ref with them; null whenever the partial result could differ from a whole load.
// Clean sliced commits project directly from the records just written, and merging large partition maps is deferred until `loaded` is read.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ReverseIndexedMap } from '../../../../shared/collections/reverse-indexed-map'
import { isTransientEditorContentType } from '../../../../shared/workspace-layout/editor-tabs/saved-editor-tab-restore'
import {
  loadWorkspaceLayoutParts,
  workspaceKeys
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import {
  legacyStoredShareRefs,
  loadedShareRefs,
  sliceWorkspaceSession,
  storedShareRefs,
  workspaceMembership
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import type { WorkspaceLayoutLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { projectCommittedSliceRecords } from './committed-slice-partition-projection'
import {
  buildPendingMerge,
  extractWorkspaceSlice,
  makeDeferredPartitionLoad,
  type PartitionLoad,
  type PartitionRefs,
  type WorkspacePartialSlice
} from './deferred-partition-merge'
import { partialLoadDeltaBetween, recordLoadDelta } from './partition-load-delta'

export type { PartitionLoad }
export { partialLoadDeltaBetween }

export function hasTransientContentTab(workspace: WorkspaceLayout): boolean {
  return workspace.tabs.some(
    (tab) =>
      isTransientEditorContentType(tab.kind) ||
      (tab.kind === 'editor' && tab.entityId.startsWith('html-preview::'))
  )
}

/** Read one workspace from a PartitionLoad without materializing pending full-partition map copies. */
export function workspaceFromPartitionLoad(
  load: PartitionLoad,
  key: string
): WorkspaceLayout | undefined {
  if (load.pending) {
    if (load.pending.byKey.has(key)) {
      return load.pending.byKey.get(key)?.workspace
    }
    return load.pending.baseLoaded.layout.workspaces[key]
  }
  return load.loaded.layout.workspaces[key]
}

/** Past this many tied workspaces a whole load is as cheap and simpler to trust. */
export const MAX_RELOADED_WORKSPACES = 64

const hasEntries = (record: Readonly<Record<string, unknown>> | undefined): boolean =>
  record !== undefined && Object.keys(record).length > 0

export function loadWholePartition(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  context: WorkspaceLayoutLoadContext
): PartitionLoad {
  const { loaded, subsumedByKey } = loadWorkspaceLayoutParts(hostId, session, context)
  // Window-owned builds and legacy surface tombstones keep whole loads.
  if (hasEntries(session.terminalSurfaceTombstonesByPaneKey)) {
    return { loaded }
  }
  const rank = new Map(workspaceKeys(session).map((key, at) => [key, at]))
  const refs: PartitionRefs = {
    byKey: new ReverseIndexedMap((value) => value),
    rank,
    membership: new Map<string, number>(),
    subsumedByKey,
    transientTabKeys: new Set<string>(),
    hasUnrankedWorkspaces: Object.keys(loaded.layout.workspaces).length > rank.size
  }
  for (const key of refs.rank.keys()) {
    const workspace = loaded.layout.workspaces[key]
    if (!workspace) {
      return { loaded }
    }
    const stored = storedShareRefs(session, key) ?? legacyStoredShareRefs(session, key)
    refs.byKey.set(key, new Set([...stored.refs, ...loadedShareRefs(workspace)]))
    refs.membership.set(key, workspaceMembership(session, key))
    if (hasTransientContentTab(workspace)) {
      refs.transientTabKeys.add(key)
    }
  }
  return { loaded, refs }
}

/** The reloaded partition and the workspaces it reloaded; null when only a whole load is exact. */
export function reloadWorkspaces(
  hostId: WorkspaceSessionPartitionId,
  previous: PartitionLoad,
  session: WorkspaceSessionState,
  written: ReadonlySet<string>,
  context: WorkspaceLayoutLoadContext,
  viewOnlyKeys?: readonly string[]
): {
  load: PartitionLoad
  workspaces: ReadonlyMap<string, WorkspaceLayout>
  keys: readonly string[]
} | null {
  const { refs } = previous
  if (!refs || hasEntries(session.terminalSurfaceTombstonesByPaneKey)) {
    return null
  }
  const direct = projectCommittedSliceRecords(hostId, refs, session, written, context)
  if (direct) {
    const pending = buildPendingMerge(
      previous,
      session,
      direct.slices,
      refs.byKey,
      false,
      viewOnlyKeys
    )
    for (const [key, all] of direct.nextRefs) {
      refs.byKey.set(key, all)
      refs.membership.set(key, workspaceMembership(session, key))
      refs.subsumedByKey.delete(key)
      const workspace = direct.workspaces.get(key)
      if (workspace && hasTransientContentTab(workspace)) {
        refs.transientTabKeys.add(key)
      } else {
        refs.transientTabKeys.delete(key)
      }
    }
    const load = makeDeferredPartitionLoad(refs, pending)
    const deltaKeys =
      viewOnlyKeys && viewOnlyKeys.length > 0
        ? [...new Set([...direct.keys, ...viewOnlyKeys])]
        : direct.keys
    recordLoadDelta(load, previous, deltaKeys, false)
    return {
      load,
      workspaces: direct.workspaces,
      keys: deltaKeys
    }
  }
  const tied = tiedWorkspaces(refs, session, written)
  if (!tied) {
    return null
  }
  const presentKeys: string[] = []
  const removedKeys: string[] = []
  const absentKeys: string[] = []
  for (const key of tied.keys()) {
    if (workspaceMembership(session, key) === 0) {
      if (refs.rank.has(key)) {
        removedKeys.push(key)
      } else {
        absentKeys.push(key)
      }
    } else {
      presentKeys.push(key)
    }
  }
  if (removedKeys.length > 0 || absentKeys.length > 0) {
    const emptyHeld = context.emptyGroupKeys?.()
    if (emptyHeld && emptyHeld.length > 0) {
      const heldSet = new Set(emptyHeld)
      if (removedKeys.some((k) => heldSet.has(k)) || absentKeys.some((k) => heldSet.has(k))) {
        return null
      }
    }
    if (absentKeys.some((k) => workspaceFromPartitionLoad(previous, k) !== undefined)) {
      return null
    }
  }
  // A new workspace, or one whose map membership changed, can take another place in partition order.
  // Deleting a workspace, or appending new workspaces strictly at the tail, preserves all existing order.
  const membershipChanged = presentKeys.some(
    (key) => !refs.rank.has(key) || workspaceMembership(session, key) !== refs.membership.get(key)
  )
  // With no workspace tied, the empty slice still refreshes partition-wide view selections.
  // Tied workspaces load in partition order, which a write may have changed (a frozen workspace is re-added last).
  // Kept apart until the reload succeeds: a bail-out leaves the previous load's refs as they were.
  const rank =
    presentKeys.length > 1 || membershipChanged
      ? new Map(workspaceKeys(session).map((key, at) => [key, at]))
      : refs.rank
  const addedCount = membershipChanged ? presentKeys.filter((key) => !refs.rank.has(key)).length : 0
  const pureTailAppend =
    addedCount > 0 &&
    removedKeys.length === 0 &&
    !refs.hasUnrankedWorkspaces &&
    rank.size === refs.rank.size + addedCount &&
    presentKeys.every((key) =>
      refs.rank.has(key)
        ? workspaceMembership(session, key) === refs.membership.get(key)
        : !previous.pending?.byKey.has(key) && (rank.get(key) ?? -1) >= rank.size - addedCount
    )
  const moved =
    membershipChanged &&
    !pureTailAppend &&
    (removedKeys.length > 0 ||
      rank.size !== refs.rank.size ||
      presentKeys.some((key) => !refs.rank.has(key) || rank.get(key) !== refs.rank.get(key)))
  const sortedPresentKeys =
    presentKeys.length > 1
      ? presentKeys.sort((left, right) => rank.get(left)! - rank.get(right)!)
      : presentKeys
  const nextRefs = new Map<string, ReadonlySet<string>>()
  const workspacesByKey = new Map<string, WorkspaceLayout>()
  const slicesByKey = new Map<string, WorkspacePartialSlice | null>()
  let loadedSubsumedByKey: Map<string, ReadonlyMap<string, string>> | null = null
  if (sortedPresentKeys.length > 0) {
    const subsumedElsewhere = new Map<string, string>()
    for (const [key, subsumed] of refs.subsumedByKey) {
      if (!tied.has(key)) {
        subsumed.forEach((canonical, tabId) => subsumedElsewhere.set(tabId, canonical))
      }
    }
    const worktreeIds = new Set(sortedPresentKeys.map((key) => tied.get(key)!.worktreeId))
    const part = loadWorkspaceLayoutParts(
      hostId,
      sliceWorkspaceSession(session, sortedPresentKeys, worktreeIds, { forRead: true }),
      // A lone chooser's workspace has no saved record, so it never ties into a slice (a write naming it
      // finds no stored refs and loads whole): the slice places none.
      { ...context, emptyGroupKeys: () => [] },
      subsumedElsewhere
    )
    loadedSubsumedByKey = part.subsumedByKey
    for (const key of sortedPresentKeys) {
      const workspace = part.loaded.layout.workspaces[key]
      if (!workspace) {
        return null
      }
      const all = new Set([...tied.get(key)!.refs, ...loadedShareRefs(workspace)])
      // A minted pane id or a newly resolved worktree id can tie a workspace the slice left out.
      for (const ref of all) {
        for (const sharer of refs.byKey.keysFor(ref)) {
          if (!tied.has(sharer)) {
            return null
          }
        }
      }
      nextRefs.set(key, all)
      workspacesByKey.set(key, workspace)
      slicesByKey.set(key, extractWorkspaceSlice(key, workspace, part.loaded))
    }
  }
  for (const key of removedKeys) {
    slicesByKey.set(key, null)
  }
  const pending = buildPendingMerge(previous, session, slicesByKey, refs.byKey, moved, viewOnlyKeys)
  refs.rank = rank
  for (const key of removedKeys) {
    refs.byKey.delete(key)
    refs.rank.delete(key)
    refs.membership.delete(key)
    refs.subsumedByKey.delete(key)
    refs.transientTabKeys.delete(key)
  }
  for (const [key, all] of nextRefs) {
    refs.byKey.set(key, all)
    refs.membership.set(key, workspaceMembership(session, key))
    const workspace = workspacesByKey.get(key)
    if (workspace && hasTransientContentTab(workspace)) {
      refs.transientTabKeys.add(key)
    } else {
      refs.transientTabKeys.delete(key)
    }
    const subsumed = loadedSubsumedByKey?.get(key)
    if (subsumed) {
      refs.subsumedByKey.set(key, subsumed)
    } else {
      refs.subsumedByKey.delete(key)
    }
  }
  const keys = removedKeys.length > 0 ? [...sortedPresentKeys, ...removedKeys] : sortedPresentKeys
  const deltaKeys =
    viewOnlyKeys && viewOnlyKeys.length > 0 ? [...new Set([...keys, ...viewOnlyKeys])] : keys
  const load = makeDeferredPartitionLoad(refs, pending)
  recordLoadDelta(load, previous, deltaKeys, moved)
  return { load, workspaces: workspacesByKey, keys: deltaKeys }
}

/** The written workspaces closed under shared refs, old and new, with their stored refs; null past the cap or for a workspace whose legacy rows only a whole load resolves. */
function tiedWorkspaces(
  refs: PartitionRefs,
  session: WorkspaceSessionState,
  written: ReadonlySet<string>
): Map<string, { refs: ReadonlySet<string>; worktreeId: string }> | null {
  const tied = new Map<string, { refs: ReadonlySet<string>; worktreeId: string }>()
  // Only surviving/added workspaces reload through loadWorkspaceLayoutParts; pure deletions are O(1) map drops.
  const isAbsent = (key: string): boolean => workspaceMembership(session, key) === 0
  let presentCount = 0
  const countPresent = (key: string): boolean =>
    isAbsent(key) || ++presentCount <= MAX_RELOADED_WORKSPACES
  for (const key of written) {
    if (!countPresent(key)) {
      return null
    }
  }
  const queued = new Set(written)
  const queue = [...written]
  for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
    const stored = storedShareRefs(session, key)
    if (!stored) {
      return null
    }
    tied.set(key, stored)
    for (const ref of [...stored.refs, ...(refs.byKey.get(key) ?? [])]) {
      for (const sharer of refs.byKey.keysFor(ref)) {
        if (!queued.has(sharer)) {
          if (!countPresent(sharer)) {
            return null
          }
          queued.add(sharer)
          queue.push(sharer)
        }
      }
    }
  }
  return tied
}
