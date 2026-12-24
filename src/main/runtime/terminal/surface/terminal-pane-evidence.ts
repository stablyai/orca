import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { terminalLayoutContainsLeaf } from '../../../../shared/workspace-session/workspace-session-pane-ownership'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import { resolveTerminalSessionWorktreeId } from '../../workspaces/catalog/runtime-worktree-path-identity'

export type TerminalPaneEvidenceHost = {
  /** The window graph's tab and pane. */
  getTab(tabId: string): { worktreeId: string } | undefined
  getLeaf(tabId: string, leafId: string): { worktreeId: string; ptyId: string | null } | undefined
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
  getPtyIncarnationId(ptyId: string): PtyIncarnationId | null | undefined
  getMobileSnapshots(): Iterable<[string, Pick<RuntimeMobileSessionTabsSnapshot, 'tabs'>]>
}

/** Whether a pane exists, from the window's graph, the saved session and the published tab list. */
export class TerminalPaneEvidence {
  constructor(private readonly host: TerminalPaneEvidenceHost) {}

  /** A mounted view can drain its exited process after durable retirement removed the binding. */
  hasWindowView(worktreeId: string, tabId: string, leafId: string): boolean {
    const tab = this.host.getTab(tabId)
    const leaf = this.host.getLeaf(tabId, leafId)
    return Boolean(
      tab &&
      leaf &&
      worktreeIdsEqual(tab.worktreeId, worktreeId) &&
      worktreeIdsEqual(leaf.worktreeId, worktreeId)
    )
  }

  /** Null when nothing shows `ptyId` in that pane, or the pane's saved terminal is a different one. */
  resolveSplitSource(
    worktreeId: string,
    tabId: string,
    leafId: string,
    ptyId: string
  ):
    | {
        persisted: true
        rendererRunsOtherPty: boolean
        persistedWorktreeId: string | null
        persistedIncarnationId: string | null
        liveIncarnationId: string | null
      }
    | {
        persisted: false
        persistedWorktreeId: null
        persistedIncarnationId: null
        liveIncarnationId: string | null
      }
    | null {
    const session = this.host.getWorkspaceSession(worktreeId)
    const sessionWorktreeId = session ? resolveTerminalSessionWorktreeId(session, worktreeId) : null
    const persistedTab = sessionWorktreeId
      ? session?.tabsByWorktree[sessionWorktreeId]?.find(
          (tab) => tab.id === tabId && worktreeIdsEqual(tab.worktreeId, worktreeId)
        )
      : undefined
    const persistedLayout = session?.terminalLayoutsByTabId?.[tabId]
    const persistedIncarnationId =
      session?.terminalPtyIncarnationsByPaneKey?.[makePaneKey(tabId, leafId)] ?? null
    const liveIncarnationId = this.host.getPtyIncarnationId(ptyId) ?? null
    if (
      persistedIncarnationId &&
      liveIncarnationId &&
      persistedIncarnationId !== liveIncarnationId
    ) {
      return null
    }
    const persisted = Boolean(
      persistedTab &&
      persistedLayout?.ptyIdsByLeafId?.[leafId] === ptyId &&
      terminalLayoutContainsLeaf(persistedLayout.root, leafId)
    )
    const rendererTab = this.host.getTab(tabId)
    const rendererLeaf = this.host.getLeaf(tabId, leafId)
    // A mounted pane can publish before its PTY binds; persisted identity fences that gap.
    const rendererMounted = Boolean(
      rendererTab &&
      rendererLeaf &&
      worktreeIdsEqual(rendererTab.worktreeId, worktreeId) &&
      worktreeIdsEqual(rendererLeaf.worktreeId, worktreeId) &&
      (rendererLeaf.ptyId === ptyId || (persisted && rendererLeaf.ptyId === null))
    )
    // Only a contradiction is trusted: the window's graph lags, so an unlisted pane proves nothing.
    const rendererRunsOtherPty = Boolean(rendererLeaf?.ptyId && rendererLeaf.ptyId !== ptyId)
    if (persisted && persistedLayout) {
      return {
        persisted: true,
        rendererRunsOtherPty,
        persistedWorktreeId: sessionWorktreeId,
        persistedIncarnationId,
        liveIncarnationId
      }
    }
    // Why: renderer adoption can precede graph sync; this path still requires reveal success before commit.
    const projected = [...this.host.getMobileSnapshots()].some(
      ([candidateWorktreeId, snapshot]) =>
        worktreeIdsEqual(candidateWorktreeId, worktreeId) &&
        snapshot.tabs.some(
          (tab) =>
            tab.type === 'terminal' &&
            tab.parentTabId === tabId &&
            tab.leafId === leafId &&
            (tab.ptyId === ptyId || tab.parentLayout?.ptyIdsByLeafId?.[leafId] === ptyId)
        )
    )
    if (!rendererMounted && !projected) {
      return null
    }
    return {
      persisted: false,
      persistedWorktreeId: null,
      persistedIncarnationId: null,
      liveIncarnationId
    }
  }
}
