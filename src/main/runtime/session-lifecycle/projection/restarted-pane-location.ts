import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { layoutContainsLeafId } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { findTerminalTabIdForLeaf } from '../../../persistence/terminal-topology/pane-ownership/terminal-topology-membership'
import type { RestoredPane } from '../../terminal/recovery/restored-pane-start'
import type { WorktreeSleepResumeCapture } from '../../terminal/stop/worktree-sleep-resume-records'

/** The leaf can move while the host waits for exit. Its failure recovery must follow it too. */
export function restartedPaneLocation(
  session: WorkspaceSessionState | null,
  pane: RestoredPane,
  capture: WorktreeSleepResumeCapture | null,
  ptyId: string
): RestoredPane {
  const { tabId, leafId, worktreeId } = pane
  const root = session?.terminalLayoutsByTabId?.[tabId]?.root
  if (root && layoutContainsLeafId(root, leafId)) {
    return pane
  }
  const target = findTerminalTabIdForLeaf(session ?? undefined, leafId)
  if (!target || !session?.tabsByWorktree[worktreeId]?.some((tab) => tab.id === target)) {
    return pane
  }
  const saved = capture?.get(ptyId)
  if (saved) {
    const from = makePaneKey(tabId, leafId)
    const to = makePaneKey(target, leafId)
    saved.records = saved.records.map((record) =>
      record.paneKey === from ? { ...record, paneKey: to, tabId: target } : record
    )
    saved.retiredPaneKeys = saved.retiredPaneKeys.map((key) => (key === from ? to : key))
  }
  return { ...pane, tabId: target }
}
