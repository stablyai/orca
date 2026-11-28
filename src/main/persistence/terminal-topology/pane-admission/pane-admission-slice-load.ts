// Load only the workspaces a layout command can read: its own, those holding an id it names, and every workspace the Loader ties to them.

import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { ReverseIndexedMap } from '../../../../shared/collections/reverse-indexed-map'
import {
  loadWorkspaceLayoutWithoutReport,
  workspaceKeys
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { resolveWorktreeId } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-records'
import {
  leafShareRef,
  loadedShareRefs,
  rowShareRef,
  sliceWorkspaceSession,
  storedShareRefs,
  worktreeShareRef
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type {
  LoadedWorkspaceLayout,
  WorkspaceLayoutLoadContext
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

/** Past this many tied workspaces a whole load is as cheap and simpler to trust. */
const MAX_SLICED_WORKSPACES = 64

/** The workspace a command targets and the tab, pane, group and terminal ids it names. */
export type PaneCommandIds = {
  workspace: string
  tabIds: readonly (string | undefined)[]
  leafIds: readonly (string | undefined)[]
  groupIds?: readonly (string | undefined)[]
}

const tabShareRef = (tabId: string): string => `tab:${tabId}`
const groupShareRef = (groupId: string): string => `group:${groupId}`

/** Loader refs plus the tab and group ids commands check across workspaces. */
function workspaceRefs(session: WorkspaceSessionState, key: string): Set<string> | null {
  const stored = storedShareRefs(session, key)
  if (!stored) {
    return null
  }
  for (const tab of session.unifiedTabs?.[key] ?? []) {
    stored.refs.add(tabShareRef(tab.id))
    stored.refs.add(tabShareRef(tab.entityId))
  }
  for (const group of session.tabGroups?.[key] ?? []) {
    stored.refs.add(groupShareRef(group.id))
  }
  return stored.refs
}

const named = (ids: readonly (string | undefined)[] | undefined): string[] =>
  (ids ?? []).filter((id) => id !== undefined)

/** A workspace's refs, kept while the records they came from are the same objects (writes replace what they change). */
type RefsMemo = { inputs: readonly unknown[]; refs: Set<string> | null }
/** Keyed on a workspace's own records, so a deleted workspace's entry goes with them. */
const refsMemo = new WeakMap<object, RefsMemo>()

function memoizedWorkspaceRefs(session: WorkspaceSessionState, key: string): Set<string> | null {
  const rows = session.tabsByWorktree?.[key]
  const inputs: readonly unknown[] = [
    key,
    rows,
    session.unifiedTabs?.[key],
    session.tabGroups?.[key],
    session.openFilesByWorktree?.[key],
    session.browserTabsByWorktree?.[key],
    ...(rows ?? []).map((row) => session.terminalLayoutsByTabId?.[row.id])
  ]
  const owner = inputs.find((input): input is object => typeof input === 'object' && !!input)
  if (!owner) {
    return workspaceRefs(session, key)
  }
  const memo = refsMemo.get(owner)
  if (
    memo &&
    memo.inputs.length === inputs.length &&
    memo.inputs.every((input, index) => input === inputs[index])
  ) {
    return memo.refs
  }
  const refs = workspaceRefs(session, key)
  refsMemo.set(owner, { inputs, refs })
  return refs
}

function commandRefs(session: WorkspaceSessionState, ids: PaneCommandIds): string[] {
  const tabIds = named(ids.tabIds)
  const refs = [
    worktreeShareRef(resolveWorktreeId({ session, key: ids.workspace })),
    ...tabIds.flatMap((tabId) => [tabShareRef(tabId), rowShareRef(tabId)]),
    ...named(ids.leafIds).map(leafShareRef),
    ...named(ids.groupIds).map(groupShareRef)
  ]
  for (const tabId of tabIds) {
    // Main refuses to recreate a tab whose closed record sits in another workspace.
    const closed = session.closedTerminalTabTombstonesByTabId?.[tabId]
    if (closed) {
      refs.push(worktreeShareRef(closed.worktreeId))
    }
  }
  return refs
}

/** The workspaces a slice must hold, in each session's partition order, and the worktree ids their refs name. */
export type TiedWorkspaces = {
  tied: ReadonlySet<string>
  worktreeIds: ReadonlySet<string>
  refs: ReverseIndexedMap<string, ReadonlySet<string>, string>
}

/**
 * The seed workspaces and every workspace sharing a ref with them in any of the sessions (one partition's
 * copies, e.g. main's and a window's). Null past the cap, with legacy surface tombstones, or for a row saved
 * before pane layouts, whose pane id comes from partition-wide records.
 */
export function tieWorkspaces(
  sessions: readonly WorkspaceSessionState[],
  seedKeys: readonly string[],
  seedRefs: readonly string[]
): TiedWorkspaces | null {
  const refs = new ReverseIndexedMap<string, ReadonlySet<string>, string>((value) => value)
  for (const session of sessions) {
    const legacy = session.terminalSurfaceTombstonesByPaneKey
    if (legacy && Object.keys(legacy).length > 0) {
      return null
    }
    for (const key of workspaceKeys(session)) {
      const held = memoizedWorkspaceRefs(session, key)
      if (!held) {
        return null
      }
      const known = refs.get(key)
      refs.set(key, known ? new Set([...known, ...held]) : held)
    }
  }
  const tied = new Set<string>()
  const queue = [...seedRefs]
  const seen = new Set(queue)
  const visit = (key: string): boolean => {
    if (tied.has(key)) {
      return true
    }
    if (tied.size === MAX_SLICED_WORKSPACES) {
      return false
    }
    tied.add(key)
    for (const ref of refs.get(key)!) {
      if (!seen.has(ref)) {
        seen.add(ref)
        queue.push(ref)
      }
    }
    return true
  }
  for (const key of seedKeys) {
    if (refs.has(key) && !visit(key)) {
      return null
    }
  }
  for (let ref = queue.pop(); ref !== undefined; ref = queue.pop()) {
    for (const key of refs.keysFor(ref)) {
      if (!visit(key)) {
        return null
      }
    }
  }
  const worktreeIds = new Set(
    [...seen].flatMap((ref) => (ref.startsWith('worktree:') ? [ref.slice('worktree:'.length)] : []))
  )
  return { tied, worktreeIds, refs }
}

/** Load the tied workspaces of one session; null when a minted pane id or newly resolved worktree id ties one the slice left out. */
export function loadTiedSlice(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  { tied, worktreeIds, refs }: TiedWorkspaces,
  context: WorkspaceLayoutLoadContext
): { loaded: LoadedWorkspaceLayout; slice: WorkspaceSessionState } | null {
  const keys = workspaceKeys(session).filter((key) => tied.has(key))
  const slice = sliceWorkspaceSession(session, keys, worktreeIds)
  const loaded = loadWorkspaceLayoutWithoutReport(hostId, slice, context)
  for (const key of keys) {
    const workspace = loaded.layout.workspaces[key]
    if (!workspace) {
      return null
    }
    for (const ref of loadedShareRefs(workspace)) {
      for (const sharer of refs.keysFor(ref)) {
        if (!tied.has(sharer)) {
          return null
        }
      }
    }
  }
  return { loaded, slice }
}

/** The sliced load, or null whenever only a whole-partition load is exact. */
export function loadPaneCommandSlice(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  ids: PaneCommandIds,
  context: WorkspaceLayoutLoadContext
): { loaded: LoadedWorkspaceLayout; slice: WorkspaceSessionState } | null {
  const tied = tieWorkspaces([session], [ids.workspace], commandRefs(session, ids))
  return tied && loadTiedSlice(hostId, session, tied, context)
}

/** The sliced load when exact, with the slice it loaded; else the whole partition's. */
export function loadPaneCommandLayout(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  ids: PaneCommandIds
): { loaded: LoadedWorkspaceLayout; slice?: WorkspaceSessionState } {
  return (
    loadPaneCommandSlice(hostId, session, ids, nameBasedLoadContext()) ?? {
      loaded: loadWorkspaceLayoutWithoutReport(hostId, session, nameBasedLoadContext())
    }
  )
}
