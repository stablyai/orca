import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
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
  if (
    ORCA_LAYOUT_OWNER_IS_MAIN &&
    layout?.root &&
    !collectPersistedTerminalLeafIds(layout).includes(leafId)
  ) {
    return null
  }
  // Why: a tab saved with no layout is one pane, the one the projection lists for it.
  return layout ? layout.ptyIdsByLeafId?.[leafId] : (row.ptyId ?? undefined)
}

/** The pane keeps a sleep or resume record: it resumes from that, whatever its last terminal did. */
export function storedPaneResumeRecordIn(
  session: WorkspaceSessionState | null | undefined,
  { tabId, leafId }: RestoredPane
): boolean {
  return session?.sleepingAgentSessionsByPaneKey?.[`${tabId}:${leafId}`] !== undefined
}
