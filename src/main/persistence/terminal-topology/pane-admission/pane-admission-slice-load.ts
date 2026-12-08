// Load only the workspaces a layout command can read: its own, those holding an id it names, and every workspace tied to them.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import { resolveWorktreeId } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-records'
import {
  leafShareRef,
  rowShareRef,
  worktreeShareRef
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import {
  buildFreshSessionRefsForSession,
  groupShareRef,
  loadTiedSlice,
  pageShareRef,
  tabShareRef,
  tieWorkspaces
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type {
  LoadedWorkspaceLayout,
  WorkspaceLayoutLoadContext
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { verifyCachedSessionRefsIndex } from './sliced-command-load-oracle'

/** The workspace(s) a command targets and the tab, pane, group, and browser page ids it names. */
export type PaneCommandIds = {
  workspace: string
  extraWorkspaces?: readonly string[]
  tabIds: readonly (string | undefined)[]
  leafIds: readonly (string | undefined)[]
  groupIds?: readonly (string | undefined)[]
  pageIds?: readonly (string | undefined)[]
}

const named = (ids: readonly (string | undefined)[] | undefined): string[] =>
  (ids ?? []).filter((id) => id !== undefined)

function commandRefs(session: WorkspaceSessionState, ids: PaneCommandIds): string[] {
  const tabIds = named(ids.tabIds)
  const workspaces = [ids.workspace, ...(ids.extraWorkspaces ?? [])]
  const refs = [
    ...workspaces.map((key) => worktreeShareRef(resolveWorktreeId({ session, key }))),
    ...tabIds.flatMap((tabId) => [tabShareRef(tabId), rowShareRef(tabId)]),
    ...named(ids.leafIds).map(leafShareRef),
    ...named(ids.groupIds).map(groupShareRef),
    ...named(ids.pageIds).map(pageShareRef)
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

/** The sliced load for a batch of command targets, or null whenever only a whole-partition load is exact. */
export function loadBatchCommandSlice(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  items: readonly PaneCommandIds[],
  context: WorkspaceLayoutLoadContext
): { loaded: LoadedWorkspaceLayout; slice: WorkspaceSessionState } | null {
  const workspaces = [
    ...new Set(items.flatMap((item) => [item.workspace, ...(item.extraWorkspaces ?? [])]))
  ]
  const refs = items.flatMap((item) => commandRefs(session, item))
  const tied = tieWorkspaces([session], workspaces, refs, hostId)
  if (!tied) {
    return null
  }
  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
    verifyCachedSessionRefsIndex(
      session,
      tied.refs,
      () => buildFreshSessionRefsForSession(session),
      tied.orderedKeys
    )
  }
  return loadTiedSlice(hostId, session, tied, context)
}

/** The sliced load, or null whenever only a whole-partition load is exact. */
export function loadPaneCommandSlice(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  ids: PaneCommandIds,
  context: WorkspaceLayoutLoadContext
): { loaded: LoadedWorkspaceLayout; slice: WorkspaceSessionState } | null {
  return loadBatchCommandSlice(hostId, session, [ids], context)
}

/** The sliced load when exact, with the slice it loaded; else the whole partition's. */
export function loadPaneCommandLayout(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  ids: PaneCommandIds
): { loaded: LoadedWorkspaceLayout; slice?: WorkspaceSessionState } {
  const sliced = loadPaneCommandSlice(hostId, session, ids, nameBasedLoadContext())
  if (sliced) {
    return sliced
  }
  recordLayoutFallback('pane_admission.slice_fallback')
  return {
    loaded: loadWorkspaceLayoutWithoutReport(hostId, session, nameBasedLoadContext())
  }
}
