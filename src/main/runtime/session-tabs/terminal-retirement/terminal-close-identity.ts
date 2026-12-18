import { OrcaRuntimeWithPersistTerminalSurfaceRetirements } from './terminal-surface-retirements'
import { captureAcknowledgedTerminalTabRetirement } from '../../terminal/surface/workspace-session-terminal-tab-retirement-identity'
import type { TerminalSurfaceCloseTarget } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-surface-close-target'
import {
  resolveTerminalCloseTarget,
  type PaneCloseResolution
} from '../../terminal/surface/terminal-surface-close'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { publishedPtyId } from '../../session-lifecycle/close/stop-mobile-terminal-pane'

export abstract class RuntimeTerminalCloseIdentity extends OrcaRuntimeWithPersistTerminalSurfaceRetirements {
  /** Resolves a close main started against the copy of the tab's panes its layout owner holds. */
  protected resolveTerminalCloseTarget(
    worktreeId: string,
    target: TerminalSurfaceCloseTarget
  ): PaneCloseResolution | 'tab' {
    const graphLeafIds: string[] = []
    for (const leaf of this.leaves.values()) {
      if (leaf.tabId === target.tabId) {
        graphLeafIds.push(leaf.leafId)
      }
    }
    return resolveTerminalCloseTarget(target, {
      rendererListsTab: this.tabs.has(target.tabId),
      snapshotRows: (this.mobileSessionTabsByWorktree.get(worktreeId)?.tabs ?? []).filter(
        (row): row is RuntimeMobileSessionTerminalTab =>
          row.type === 'terminal' && row.parentTabId === target.tabId
      ),
      graphLeafIds,
      sessionLayout:
        this.getWorkspaceSessionForWorktree(worktreeId)?.terminalLayoutsByTabId?.[target.tabId]
    })
  }

  protected captureTerminalTabRetirement(worktreeId: string, tabId: string) {
    const originalHostId = this.getWorkspaceSessionHostIdForTab(worktreeId, tabId)
    return captureAcknowledgedTerminalTabRetirement(worktreeId, tabId, () => {
      const resolvedHostId = this.getWorkspaceSessionHostIdForTab(worktreeId, tabId)
      const resolvedSession = this.store?.getWorkspaceSession?.(resolvedHostId)
      // Emptying the last tab may reroute the worktree to its catalog host.
      const hostId = resolvedSession?.tabsByWorktree[worktreeId]?.some((tab) => tab.id === tabId)
        ? resolvedHostId
        : originalHostId
      return {
        hostId,
        session: this.store?.getWorkspaceSession?.(hostId) ?? null,
        snapshot: this.mobileSessionTabsByWorktree.get(worktreeId),
        incarnationOf: (ptyId) => this.ptysById.get(ptyId)?.incarnationId
      }
    })
  }

  /** Refresh can discover a terminal, but cannot retarget a close that already had an owner. */
  protected capturePublishedTerminalClose(worktreeId: string, tabId: string) {
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    const owners = (frame?: RuntimeMobileSessionTabsSnapshot) =>
      new Map(
        frame?.tabs.flatMap((row) => {
          if (row.type !== 'terminal' || (row.id !== tabId && row.parentTabId !== tabId)) {
            return []
          }
          const id = publishedPtyId(row)
          const incarnation = row.incarnationId ?? (id && this.ptysById.get(id)?.incarnationId)
          return [[row.id, { id, incarnation }] as const]
        })
      )
    const captured = owners(snapshot)
    return () => {
      const latest = this.mobileSessionTabsByWorktree.get(worktreeId)
      if (!captured.size || !latest) {
        return true
      }
      return (
        latest.worktreeInstanceId === snapshot?.worktreeInstanceId &&
        [...owners(latest)].every(([key, { id, incarnation }]) => {
          const original = captured.get(key)
          return (
            !!original &&
            (!id || id === original.id) &&
            (!original.incarnation || !incarnation || original.incarnation === incarnation)
          )
        })
      )
    }
  }
}
