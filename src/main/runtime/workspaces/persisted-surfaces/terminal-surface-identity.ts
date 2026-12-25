import { resolveTerminalSessionWorktreeId } from '../catalog/runtime-worktree-path-identity'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { layoutContainsLeafId } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import type { RuntimeSyncedTab } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PtyPane } from '../../terminal/surface/pty-pane-query'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'

export type ExactPersistedTerminalSurface = {
  worktreeId: string
  tabId: string
  leafId: string
  ptyId: string
  incarnationId: string
}

export type ExactTerminalSurface = ExactPersistedTerminalSurface & { terminalHandle: string }

export type TerminalSurfaceIdentityHost = {
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
  getOwnWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
  isGraphReady(): boolean
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  paneOf(pty: RuntimePtyWorktreeRecord): PtyPane
  getHandle(ptyId: string): string | undefined
  getTab(tabId: string): RuntimeSyncedTab | undefined
  getLeaf(tabId: string, leafId: string): RuntimeLeafRecord | undefined
  getLeavesForPty(ptyId: string): readonly RuntimeLeafRecord[]
}

/** Checks a terminal's recorded pane against the saved session and the live graph. */
export class TerminalSurfaceIdentity {
  constructor(private readonly host: TerminalSurfaceIdentityHost) {}

  /** The host's saved session, when it still lists `tabId` under this worktree. */
  private getSessionListingTab(
    worktreeId: string,
    tabId: string,
    session = this.host.getWorkspaceSession(worktreeId)
  ): WorkspaceSessionState | null {
    const sessionWorktreeId = session ? resolveTerminalSessionWorktreeId(session, worktreeId) : null
    return session &&
      sessionWorktreeId &&
      session.tabsByWorktree[sessionWorktreeId]?.some((candidate) => candidate.id === tabId)
      ? session
      : null
  }

  isPersisted(worktreeId: string, tabId: string, leafId: string): boolean {
    // Emptying a rotated partition reroutes reads to an older copy that may still list the retired surface.
    const layout = this.getSessionListingTab(
      worktreeId,
      tabId,
      this.host.getOwnWorkspaceSession(worktreeId)
    )?.terminalLayoutsByTabId[tabId]
    return Boolean(layout && layoutContainsLeafId(layout.root, leafId))
  }

  matchesPersisted(expected: ExactPersistedTerminalSurface): boolean {
    const session = this.getSessionListingTab(expected.worktreeId, expected.tabId)
    const paneKey = makePaneKey(expected.tabId, expected.leafId)
    return Boolean(
      session &&
      session.terminalLayoutsByTabId[expected.tabId]?.ptyIdsByLeafId?.[expected.leafId] ===
        expected.ptyId &&
      session.terminalPtyIncarnationsByPaneKey?.[paneKey] === expected.incarnationId
    )
  }

  matchesLive(expected: ExactTerminalSurface): boolean {
    if (!this.host.isGraphReady()) {
      return false
    }
    const pty = this.host.getPty(expected.ptyId)
    if (
      !pty?.connected ||
      pty.incarnationId !== expected.incarnationId ||
      this.host.paneOf(pty).tabId !== expected.tabId ||
      this.host.paneOf(pty).paneKey !== makePaneKey(expected.tabId, expected.leafId) ||
      !worktreeIdsEqual(pty.worktreeId, expected.worktreeId) ||
      this.host.getHandle(expected.ptyId) !== expected.terminalHandle
    ) {
      return false
    }
    const tab = this.host.getTab(expected.tabId)
    const leaf = this.host.getLeaf(expected.tabId, expected.leafId)
    const ptyLeaves = this.host.getLeavesForPty(expected.ptyId)
    return (
      Boolean(tab && worktreeIdsEqual(tab.worktreeId, expected.worktreeId)) &&
      Boolean(
        leaf &&
        leaf.ptyId === expected.ptyId &&
        worktreeIdsEqual(leaf.worktreeId, expected.worktreeId)
      ) &&
      ptyLeaves.length === 1 &&
      ptyLeaves[0]?.tabId === expected.tabId &&
      ptyLeaves[0]?.leafId === expected.leafId
    )
  }
}
