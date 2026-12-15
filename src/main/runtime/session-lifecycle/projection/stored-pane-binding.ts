import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { collectPersistedTerminalLeafIds } from '../../terminal/surface/mobile-session-layout-projection'
import type { RestoredPane } from '../../terminal/recovery/restored-pane-start'

/** The pane's stored terminal; undefined while unbound, null once the layout no longer holds it. */
export function storedPaneBindingIn(
  session: WorkspaceSessionState | null | undefined,
  { worktreeId, tabId, leafId }: RestoredPane
): string | null | undefined {
  const row = session?.tabsByWorktree?.[worktreeId]?.find((candidate) => candidate.id === tabId)
  if (!row) {
    return null
  }
  const layout = session?.terminalLayoutsByTabId?.[tabId]
  // A pane closed out of a split is gone though its sibling keeps the tab.
  if (layout?.root && !collectPersistedTerminalLeafIds(layout).includes(leafId)) {
    return null
  }
  // Why: a tab saved with no layout is one pane, the one the projection lists for it.
  return layout ? layout.ptyIdsByLeafId?.[leafId] : (row.ptyId ?? undefined)
}

/** Resolves the tab's holding partition first (matching layout apply), falling back to the workspace session. */
export function storedPaneBindingForTab(
  pane: RestoredPane,
  hostIdsForTab: (worktreeId: string, tabId: string) => readonly string[],
  sessionForHost: (hostId: string) => WorkspaceSessionState | null | undefined,
  sessionForWorktree: (worktreeId: string) => WorkspaceSessionState | null | undefined
): string | null | undefined {
  const hostId = hostIdsForTab(pane.worktreeId, pane.tabId)[0]
  const session = (hostId ? sessionForHost(hostId) : null) ?? sessionForWorktree(pane.worktreeId)
  return storedPaneBindingIn(session, pane)
}

/** The pane keeps a sleep or resume record: it resumes from that, whatever its last terminal did. */
export function storedPaneResumeRecordIn(
  session: WorkspaceSessionState | null | undefined,
  { tabId, leafId }: RestoredPane
): boolean {
  return session?.sleepingAgentSessionsByPaneKey?.[`${tabId}:${leafId}`] !== undefined
}
