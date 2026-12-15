import { OrcaRuntimeWithOnClientDisconnected } from '../layout/terminal-client-disconnect'
import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'

import { closedPaneOfExitedPty, type ClosedPaneOfExit } from './closed-pane-of-exited-pty'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { RuntimeTerminalResolvePane } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RetiredTerminalSurface } from '../surface/mobile-session-terminal-retirement'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'

export abstract class RuntimePtyExitSurfaceReads extends OrcaRuntimeWithOnClientDisconnected {
  abstract resolveTerminalPane(paneKey: string): RuntimeTerminalResolvePane

  /** Another process, or a later incarnation of this one, already runs in the pane; with no
   *  `ptyId`, any connected process does. */
  protected paneHasSuccessorProcess(
    paneKey: string,
    ptyId: string | null,
    exitIncarnationId: PtyIncarnationId | undefined
  ): boolean {
    try {
      const current = this.resolveTerminalPane(paneKey)
      if (ptyId === null) {
        // A slept or host-lost terminal stays recorded in its pane, disconnected: no reader.
        return Boolean(current.ptyId && current.connected !== false)
      }
      return Boolean(
        current.ptyId &&
        (current.ptyId !== ptyId ||
          (exitIncarnationId &&
            current.incarnationId &&
            current.incarnationId !== exitIncarnationId))
      )
    } catch {
      // A closed pane has no successor process to protect.
      return false
    }
  }

  /** The pane main's close already dropped, from its closed-pane record; null while main holds it. */
  protected closedPaneOfExit(
    pty: RuntimePtyWorktreeRecord | undefined,
    exitIncarnationId: PtyIncarnationId | undefined
  ): ClosedPaneOfExit | null {
    if (!pty || this.paneOfPty(pty).paneKey) {
      return null
    }
    return closedPaneOfExitedPty(
      this.store,
      this.tryGetWorkspaceSessionHostIdForWorktree(pty.worktreeId),
      pty,
      exitIncarnationId ?? pty.incarnationId
    )
  }

  protected collectExactExitSurfaces(
    ptyId: string,
    pty: RuntimePtyWorktreeRecord | undefined,
    closedPane: ClosedPaneOfExit | null
  ): Pick<RetiredTerminalSurface, 'worktreeId' | 'parentTabId' | 'leafId'>[] {
    const exactSurfaceByKey = new Map<
      string,
      Pick<RetiredTerminalSurface, 'worktreeId' | 'parentTabId' | 'leafId'>
    >()
    const addExactSurface = (worktreeId: string, parentTabId: string, leafId: string): void => {
      exactSurfaceByKey.set(`${worktreeId}\0${parentTabId}\0${leafId}`, {
        worktreeId,
        parentTabId,
        leafId
      })
    }
    for (const [worktreeId, snapshot] of this.mobileSessionTabsByWorktree) {
      for (const tab of snapshot.tabs) {
        if (
          tab.type === 'terminal' &&
          (tab.ptyId === ptyId || tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId] === ptyId)
        ) {
          addExactSurface(worktreeId, tab.parentTabId, tab.leafId)
        }
      }
    }
    for (const leaf of this.getLeavesForPty(ptyId)) {
      addExactSurface(leaf.worktreeId, leaf.tabId, leaf.leafId)
    }
    const recorded = closedPane ?? this.paneOfPty(pty)
    const parsedPaneKey = parsePaneKey(recorded.paneKey ?? '')
    if (pty && recorded.tabId && parsedPaneKey) {
      // The tab list its pane is in: a teammate's own workspace for theirs.
      addExactSurface(pty.worktreeId, recorded.tabId, parsedPaneKey.leafId)
    }
    return [...exactSurfaceByKey.values()]
  }

  protected notifyPtyExitListeners(ptyId: string): void {
    const listeners = this.ptyExitListenersByPtyId.get(ptyId)
    if (!listeners) {
      return
    }
    this.ptyExitListenersByPtyId.delete(ptyId)
    for (const listener of listeners) {
      try {
        listener()
      } catch {
        // A subscriber cannot change exit cleanup for other waiters.
      }
    }
  }
}
