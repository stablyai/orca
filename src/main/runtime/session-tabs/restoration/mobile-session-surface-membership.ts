import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSyncedLeaf
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { hasHostAuthoritativeTerminalMembership } from '../../../persistence/terminal-topology/pane-ownership/terminal-topology-membership'
import type { PtyPane } from '../../terminal/surface/pty-pane-query'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { retireTerminalSurfacesFromSnapshot } from '../../terminal/surface/mobile-session-terminal-retirement'

export type MobileSessionSurfaceMembershipHost = {
  getSnapshot(worktreeId: string): RuntimeMobileSessionTabsSnapshot | undefined
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
  hasTopologyRevision(repoId: string): boolean
  hasPersistedSurface(worktreeId: string, tabId: string, leafId: string): boolean
  getMainOwnedWorkspaces(): ReadonlySet<string> | undefined
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  paneOf(pty: RuntimePtyWorktreeRecord | undefined): PtyPane
}

/** Which terminal panes a workspace's session may list, so late frames cannot bring back retired ones. */
export class MobileSessionSurfaceMembership {
  constructor(private readonly host: MobileSessionSurfaceMembershipHost) {}

  private snapshotHasSurface(worktreeId: string, parentTabId: string, leafId: string): boolean {
    return Boolean(
      this.host
        .getSnapshot(worktreeId)
        ?.tabs.some(
          (tab) =>
            tab.type === 'terminal' && tab.parentTabId === parentTabId && tab.leafId === leafId
        )
    )
  }

  isAllowed(
    worktreeId: string,
    parentTabId: string,
    leafId: string,
    candidatePtyId: string | null | undefined
  ): boolean {
    // Only absent sessions license membership; normalize partition misses to undefined.
    const session = this.host.getWorkspaceSession(worktreeId) ?? undefined
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    if (
      !hasHostAuthoritativeTerminalMembership(session, worktreeId) &&
      (session !== undefined || !this.host.hasTopologyRevision(repoId))
    ) {
      return true
    }
    if (this.snapshotHasSurface(worktreeId, parentTabId, leafId)) {
      return true
    }
    if (!candidatePtyId) {
      return false
    }
    const pty = this.host.getPty(candidatePtyId)
    const recorded = this.host.paneOf(pty)
    const pane = parsePaneKey(recorded.paneKey ?? '')
    return Boolean(
      pty?.connected &&
      pty.worktreeId === worktreeId &&
      recorded.tabId === parentTabId &&
      pane?.leafId === leafId
    )
  }

  fenceLeaves(leaves: readonly RuntimeSyncedLeaf[]): RuntimeSyncedLeaf[] {
    const mainOwns = this.host.getMainOwnedWorkspaces()
    return leaves.filter(
      (leaf) =>
        mainOwns?.has(leaf.worktreeId) ||
        this.isAllowed(leaf.worktreeId, leaf.tabId, leaf.leafId, leaf.ptyId)
    )
  }

  fenceSnapshot(snapshot: RuntimeMobileSessionTabsSnapshot): RuntimeMobileSessionTabsSnapshot {
    let next = snapshot
    for (const tab of snapshot.tabs) {
      if (
        tab.type !== 'terminal' ||
        this.isAllowed(snapshot.worktree, tab.parentTabId, tab.leafId, tab.ptyId) ||
        // Before PTY registration, cold restore has only saved membership; use it for the frame until surface graph leaves qualify.
        this.host.hasPersistedSurface(snapshot.worktree, tab.parentTabId, tab.leafId)
      ) {
        continue
      }
      const retired = retireTerminalSurfacesFromSnapshot({
        snapshot: next,
        ptyId: tab.ptyId ?? '',
        exactSurfaces: [{ parentTabId: tab.parentTabId, leafId: tab.leafId }],
        exactOnly: true
      })
      if (retired) {
        next = retired.snapshot
      }
    }
    return next
  }
}
