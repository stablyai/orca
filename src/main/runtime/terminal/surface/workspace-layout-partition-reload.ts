// Reload only the workspaces a write reported, plus every workspace sharing a Loader ref with them; null whenever the partial result could differ from a whole load.
// Clean sliced commits project directly from the records just written, and merging large partition maps is deferred until `loaded` is read.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ReverseIndexedMap } from '../../../../shared/collections/reverse-indexed-map'
import { isTransientEditorContentType } from '../../../../shared/workspace-layout/editor-tabs/saved-editor-tab-restore'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  loadWorkspaceLayoutParts,
  workspaceKeys
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import {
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
import { MAX_PARTIAL_RELOAD_DELTA_CHAIN } from './workspace-layout-partition-merge'

export type { PartitionLoad }

type LoadDeltaLog = {
  nextRevision: number
  entries: { revision: number; keys: readonly string[]; moved: boolean }[]
}

const partitionLoadRevisions = new WeakMap<PartitionLoad, { log: LoadDeltaLog; revision: number }>()

function recordLoadDelta(
  load: PartitionLoad,
  previous: PartitionLoad,
  keys: readonly string[],
  moved: boolean
): void {
  const prevInfo = partitionLoadRevisions.get(previous)
  if (prevInfo && prevInfo.revision === prevInfo.log.nextRevision) {
    const revision = ++prevInfo.log.nextRevision
    prevInfo.log.entries.push({ revision, keys, moved })
    if (prevInfo.log.entries.length > MAX_PARTIAL_RELOAD_DELTA_CHAIN) {
      prevInfo.log.entries.shift()
    }
    partitionLoadRevisions.set(load, { log: prevInfo.log, revision })
    return
  }
  const log: LoadDeltaLog = {
    nextRevision: 1,
    entries: [{ revision: 1, keys, moved }]
  }
  partitionLoadRevisions.set(previous, { log, revision: 0 })
  partitionLoadRevisions.set(load, { log, revision: 1 })
}

/** Collect keys reloaded between two PartitionLoads without forcing deferred `.loaded` materialization. */
export function partialLoadDeltaBetween(
  previous: PartitionLoad,
  current: PartitionLoad
): { keys: Set<string>; moved: boolean } | null {
  if (previous === current) {
    return { keys: new Set(), moved: false }
  }
  const prevInfo = partitionLoadRevisions.get(previous)
  const currInfo = partitionLoadRevisions.get(current)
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
  const keys = new Set<string>()
  let moved = false
  for (const entry of entries) {
    if (entry.revision <= prevInfo.revision) {
      continue
    }
    if (entry.revision > currInfo.revision) {
      break
    }
    if (entry.moved) {
      moved = true
    }
    for (const key of entry.keys) {
      keys.add(key)
    }
  }
  return { keys, moved }
}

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
    const pendingSlice = load.pending.byKey.get(key)
    if (pendingSlice) {
      return pendingSlice.workspace
    }
    return load.pending.baseLoaded.layout.workspaces[key]
  }
  return load.loaded.layout.workspaces[key]
}

/** Past this many tied workspaces a whole load is as cheap and simpler to trust. */
const MAX_RELOADED_WORKSPACES = 64

const hasEntries = (record: Readonly<Record<string, unknown>> | undefined): boolean =>
  record !== undefined && Object.keys(record).length > 0

const hasRowWithoutLayout = (session: WorkspaceSessionState): boolean =>
  Object.values(session.tabsByWorktree ?? {}).some((rows) =>
    rows.some((row) => !session.terminalLayoutsByTabId?.[row.id])
  )

export function loadWholePartition(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  context: WorkspaceLayoutLoadContext
): PartitionLoad {
  const { loaded, subsumedByKey } = loadWorkspaceLayoutParts(hostId, session, context)
  // Window-owned builds, legacy surface tombstones and rows saved before pane layouts keep whole loads.
  if (
    !ORCA_LAYOUT_OWNER_IS_MAIN ||
    hasEntries(session.terminalSurfaceTombstonesByPaneKey) ||
    hasRowWithoutLayout(session)
  ) {
    return { loaded }
  }
  const membership = new Map<string, number>()
  const transientTabKeys = new Set<string>()
  const refs: PartitionRefs = {
    byKey: new ReverseIndexedMap((value) => value),
    rank: new Map(workspaceKeys(session).map((key, rank) => [key, rank])),
    membership,
    subsumedByKey,
    transientTabKeys
  }
  for (const key of refs.rank.keys()) {
    const stored = storedShareRefs(session, key)
    const workspace = loaded.layout.workspaces[key]
    if (!stored || !workspace) {
      return { loaded }
    }
    refs.byKey.set(key, new Set([...stored.refs, ...loadedShareRefs(workspace)]))
    membership.set(key, workspaceMembership(session, key))
    if (hasTransientContentTab(workspace)) {
      transientTabKeys.add(key)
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
  context: WorkspaceLayoutLoadContext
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
    const pending = buildPendingMerge(previous, session, direct.slices, refs.byKey, false)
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
    recordLoadDelta(load, previous, direct.keys, false)
    return {
      load,
      workspaces: direct.workspaces,
      keys: direct.keys
    }
  }
  const tied = tiedWorkspaces(refs, session, written)
  if (!tied) {
    return null
  }
  // A new workspace, or one whose map membership changed, can take another place in partition order.
  const moved = [...tied.keys()].some(
    (key) => !refs.rank.has(key) || workspaceMembership(session, key) !== refs.membership.get(key)
  )
  // With no workspace tied, the empty slice still refreshes partition-wide view selections.
  // Tied workspaces load in partition order, which a write may have changed (a frozen workspace is re-added last).
  // Kept apart until the reload succeeds: a bail-out leaves the previous load's refs as they were.
  const rank =
    tied.size > 1 || moved ? new Map(workspaceKeys(session).map((key, at) => [key, at])) : refs.rank
  const keys = [...tied.keys()].sort((left, right) => rank.get(left)! - rank.get(right)!)
  const subsumedElsewhere = new Map<string, string>()
  for (const [key, subsumed] of refs.subsumedByKey) {
    if (!tied.has(key)) {
      subsumed.forEach((canonical, tabId) => subsumedElsewhere.set(tabId, canonical))
    }
  }
  const worktreeIds = new Set([...tied.values()].map(({ worktreeId }) => worktreeId))
  const part = loadWorkspaceLayoutParts(
    hostId,
    sliceWorkspaceSession(session, keys, worktreeIds, { forRead: true }),
    // A lone chooser's workspace has no saved record, so it never ties into a slice (a write naming it
    // finds no stored refs and loads whole): the slice places none.
    { ...context, emptyGroupKeys: () => [] },
    subsumedElsewhere
  )
  const nextRefs = new Map<string, ReadonlySet<string>>()
  const workspacesByKey = new Map<string, WorkspaceLayout>()
  const slicesByKey = new Map<string, WorkspacePartialSlice>()
  for (const key of keys) {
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
  const pending = buildPendingMerge(previous, session, slicesByKey, refs.byKey, moved)
  refs.rank = rank
  for (const [key, all] of nextRefs) {
    refs.byKey.set(key, all)
    refs.membership.set(key, workspaceMembership(session, key))
    const workspace = workspacesByKey.get(key)
    if (workspace && hasTransientContentTab(workspace)) {
      refs.transientTabKeys.add(key)
    } else {
      refs.transientTabKeys.delete(key)
    }
    const subsumed = part.subsumedByKey.get(key)
    if (subsumed) {
      refs.subsumedByKey.set(key, subsumed)
    } else {
      refs.subsumedByKey.delete(key)
    }
  }
  const load = makeDeferredPartitionLoad(refs, pending)
  recordLoadDelta(load, previous, keys, moved)
  return { load, workspaces: workspacesByKey, keys }
}

/** The written workspaces closed under shared refs, old and new, with their stored refs; null past the cap or for a workspace whose legacy rows only a whole load resolves. */
function tiedWorkspaces(
  refs: PartitionRefs,
  session: WorkspaceSessionState,
  written: ReadonlySet<string>
): Map<string, { refs: ReadonlySet<string>; worktreeId: string }> | null {
  const tied = new Map<string, { refs: ReadonlySet<string>; worktreeId: string }>()
  if (written.size > MAX_RELOADED_WORKSPACES) {
    return null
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
          if (queued.size === MAX_RELOADED_WORKSPACES) {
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
