// Load only the workspaces a layout command can read: its own, those holding an id it names, and every workspace tied to them.

import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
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
  tabShareRef,
  tieWorkspaces
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type {
  LoadedWorkspaceLayout,
  WorkspaceLayoutLoadContext
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  canCacheCommandSlice,
  clearCachedCommandSlices,
  lookupCachedCommandSlice,
  savedSliceBefore,
  storeCachedCommandSlice
} from './command-slice-cache'
import { verifyCachedSessionRefsIndex } from './sliced-command-load-oracle'

export { clearCachedCommandSlices, savedSliceBefore }

/** The workspace a command targets and the tab, pane, group and terminal ids it names. */
export type PaneCommandIds = {
  workspace: string
  tabIds: readonly (string | undefined)[]
  leafIds: readonly (string | undefined)[]
  groupIds?: readonly (string | undefined)[]
}

const named = (ids: readonly (string | undefined)[] | undefined): string[] =>
  (ids ?? []).filter((id) => id !== undefined)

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

/** The sliced load, or null whenever only a whole-partition load is exact. */
export function loadPaneCommandSlice(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  ids: PaneCommandIds,
  context: WorkspaceLayoutLoadContext
): { loaded: LoadedWorkspaceLayout; slice: WorkspaceSessionState } | null {
  const refs = commandRefs(session, ids)
  const cacheable = canCacheCommandSlice(context)
  if (cacheable) {
    const hit = lookupCachedCommandSlice(hostId, session, ids.workspace, context, refs)
    if (hit) {
      return hit
    }
  }
  const tied = tieWorkspaces([session], [ids.workspace], refs)
  if (!tied) {
    return null
  }
  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
    verifyCachedSessionRefsIndex(session, tied.refs, () => buildFreshSessionRefsForSession(session))
  }
  const result = loadTiedSlice(hostId, session, tied, context)
  if (result && cacheable) {
    const keys = tied.orderedKeys ?? [...tied.tied]
    storeCachedCommandSlice(
      hostId,
      session,
      ids.workspace,
      keys,
      tied.tied,
      tied.worktreeIds,
      context,
      result
    )
  }
  return result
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
