import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { RetiredTerminalSurface } from '../surface/mobile-session-terminal-retirement'
import type { PtyEndingDeps } from './pty-ending-contract'
import type { PtyExit } from './pty-exit-admission'

type ExitedSurface = Pick<RetiredTerminalSurface, 'worktreeId' | 'parentTabId' | 'leafId'>

/** Every tab and leaf that showed the terminal, read while the records still name them. */
export function collectExitedSurfaces(
  { records, tabs }: Pick<PtyEndingDeps, 'records' | 'tabs'>,
  { ptyId, pty, closedPane }: PtyExit
): ExitedSurface[] {
  const surfaces = new Map<string, ExitedSurface>()
  const add = (worktreeId: string, parentTabId: string, leafId: string): void => {
    surfaces.set(`${worktreeId}\0${parentTabId}\0${leafId}`, { worktreeId, parentTabId, leafId })
  }
  for (const [worktreeId, snapshot] of tabs.mobileSessionTabsByWorktree) {
    for (const tab of snapshot.tabs) {
      if (
        tab.type === 'terminal' &&
        (tab.ptyId === ptyId || tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId] === ptyId)
      ) {
        add(worktreeId, tab.parentTabId, tab.leafId)
      }
    }
  }
  for (const leaf of records.getLeavesForPty(ptyId)) {
    add(leaf.worktreeId, leaf.tabId, leaf.leafId)
  }
  const recorded = closedPane ?? records.paneOfPty(pty)
  const pane = parsePaneKey(recorded.paneKey ?? '')
  if (pty && recorded.tabId && pane) {
    // The tab list its pane is in: a teammate's own workspace for theirs.
    add(pty.worktreeId, recorded.tabId, pane.leafId)
  }
  return [...surfaces.values()]
}
