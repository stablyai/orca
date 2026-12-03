// Reload only the workspaces a write reported, plus every workspace sharing a Loader ref with them; null whenever the partial result could differ from a whole load.
// Clean sliced commits project directly from the records just written, and merging large partition maps is deferred until `loaded` is read.

import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { ReverseIndexedMap } from '../../../../shared/collections/reverse-indexed-map'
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
import {
  projectCommittedSliceRecords,
  type WorkspacePartialSlice
} from './committed-slice-partition-projection'
import {
  buildPendingMerge,
  extractWorkspaceSlice,
  makeDeferredPartitionLoad,
  type PartitionLoad,
  type PartitionRefs
} from './deferred-partition-merge'

export type { PartitionLoad }

/** Past this many tied workspaces a whole load is as cheap and simpler to trust. */
const MAX_RELOADED_WORKSPACES = 64

const hasEntries = (record: Readonly<Record<string, unknown>> | undefined): boolean =>
  record !== undefined && Object.keys(record).length > 0

const hasRowWithoutLayout = (session: WorkspaceSessionState): boolean =>
  Object.values(session.tabsByWorktree ?? {}).some((rows) =>
    rows.some((row) => !session.terminalLayoutsByTabId?.[row.id])
  )

export function loadWholePartition(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  context: WorkspaceLayoutLoadContext
): PartitionLoad {
  const { loaded, subsumedByKey } = loadWorkspaceLayoutParts(hostId, session, context)
  if (
    !ORCA_LAYOUT_OWNER_IS_MAIN ||
    hasEntries(session.terminalSurfaceTombstonesByPaneKey) ||
    hasRowWithoutLayout(session)
  ) {
    return { loaded }
  }
  const membership = new Map<string, number>()
  const refs: PartitionRefs = {
    byKey: new ReverseIndexedMap((value) => value),
    rank: new Map(workspaceKeys(session).map((key, rank) => [key, rank])),
    membership,
    subsumedByKey
  }
  for (const key of refs.rank.keys()) {
    const stored = storedShareRefs(session, key)
    const workspace = loaded.layout.workspaces[key]
    if (!stored || !workspace) {
      return { loaded }
    }
    refs.byKey.set(key, new Set([...stored.refs, ...loadedShareRefs(workspace)]))
    membership.set(key, workspaceMembership(session, key))
  }
  return { loaded, refs }
}

/** The reloaded partition and the workspaces it reloaded; null when only a whole load is exact. */
export function reloadWorkspaces(
  hostId: ExecutionHostId,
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
    }
    return {
      load: makeDeferredPartitionLoad(refs, pending),
      workspaces: direct.workspaces,
      keys: direct.keys
    }
  }
  const tied = tiedWorkspaces(refs, session, written)
  if (!tied) {
    return null
  }
  const moved = [...tied.keys()].some(
    (key) => !refs.rank.has(key) || workspaceMembership(session, key) !== refs.membership.get(key)
  )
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
    const subsumed = part.subsumedByKey.get(key)
    if (subsumed) {
      refs.subsumedByKey.set(key, subsumed)
    } else {
      refs.subsumedByKey.delete(key)
    }
  }
  return { load: makeDeferredPartitionLoad(refs, pending), workspaces: workspacesByKey, keys }
}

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
