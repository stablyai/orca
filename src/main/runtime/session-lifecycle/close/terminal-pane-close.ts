import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import type {
  TerminalPaneCloseTarget,
  TerminalSurfaceCloseTarget
} from '#shared/workspace-layout/terminal-surfaces/terminal-surface-close-target'
import { markAgentLaunchesClosedByUser } from '../../../agent-launch/agent-launch-pane-attachment'
import { retireTerminalSurfacesFromSnapshot } from '../../terminal/surface/mobile-session-terminal-retirement'
import {
  resolveTerminalCloseTarget,
  type PaneCloseResolution
} from '../../terminal/surface/terminal-surface-close'
import type { TerminalStop } from './closed-tab-terminal'
import type { SavedTerminalClose } from './saved-terminal-close'
import type { SessionTabClosingDeps } from './session-tab-closing-contract'

type PaneStop = TerminalStop & { row: RuntimeMobileSessionTerminalTab }

/** Closes one pane of a terminal tab and leaves its siblings alone. */
export class TerminalPaneClose {
  constructor(
    private readonly deps: Pick<
      SessionTabClosingDeps,
      'window' | 'host' | 'records' | 'ptyHost' | 'sessions' | 'tabs' | 'tabEdits'
    >,
    private readonly saved: SavedTerminalClose
  ) {}

  /** Resolves a close main started against the copy of the tab's panes its layout owner holds. */
  resolveTarget(
    worktreeId: string,
    target: TerminalSurfaceCloseTarget
  ): PaneCloseResolution | 'tab' {
    const { records, sessions, tabs } = this.deps
    const { tabId } = target
    return resolveTerminalCloseTarget(target, {
      rendererListsTab: records.windowTabs.has(tabId),
      snapshotRows: (tabs.mobileSessionTabsByWorktree.get(worktreeId)?.tabs ?? []).filter(
        (row): row is RuntimeMobileSessionTerminalTab =>
          row.type === 'terminal' && row.parentTabId === tabId
      ),
      graphLeafIds: [...records.leaves.values()].flatMap((leaf) =>
        leaf.tabId === tabId ? [leaf.leafId] : []
      ),
      sessionLayout:
        sessions.getWorkspaceSessionForWorktree(worktreeId)?.terminalLayoutsByTabId?.[tabId]
    })
  }

  /** Commit only this pane's membership removal, then notify the renderer; absent panes commit nothing and the tab is untouched. */
  async close(worktreeId: string, target: TerminalPaneCloseTarget, stop?: PaneStop): Promise<void> {
    // An explicit close (a phone's, the CLI's): a launch still starting or delivering there stops.
    markAgentLaunchesClosedByUser(worktreeId, target)
    try {
      await this.saved.close(worktreeId, target, { allowMissing: true })
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'workspace_session_unavailable') {
        throw error
      }
    }
    // Exit may never arrive; leaf-addressed retirement and renderer exit handling are mutually idempotent.
    this.retireRow(worktreeId, target, stop)
    const { window, host } = this.deps
    host.inputs.reconcileAgentStatusForEndedProcess?.([`${target.tabId}:${target.leafId}`])
    window
      .windowNotifierFor(worktreeId)
      ?.closeTerminalPane?.(target.tabId, target.leafId, worktreeId, stop?.terminal)
  }

  /** A paired client's close of one pane: stops only that pane's process, commits only that pane. */
  async closeListed(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab,
    stop?: TerminalStop
  ): Promise<void> {
    const { records, ptyHost, tabs } = this.deps
    // Failed kill must not retain a pane the user explicitly closed.
    const pty = stop?.terminal ?? tabs.findPtyForMobileTerminalTab(worktreeId, tab)
    if (pty?.ptyId) {
      ptyHost.ptyController?.kill(pty.ptyId)
    } else if (
      !records.windowTabs.has(tab.parentTabId) &&
      tab.ptyId &&
      parseAppSshPtyId(tab.ptyId)
    ) {
      // Without renderer kill ownership, a dormant SSH pane's durable id is the stop authority.
      ptyHost.ptyController?.kill(tab.ptyId)
    }
    const target = { kind: 'pane', tabId: tab.parentTabId, leafId: tab.leafId } as const
    await this.close(worktreeId, target, stop && { ...stop, row: tab })
  }

  private retireRow(worktreeId: string, target: TerminalPaneCloseTarget, stop?: PaneStop): void {
    const { tabId, leafId } = target
    const { records, tabs, tabEdits } = this.deps
    const snapshot = tabs.mobileSessionTabsByWorktree.get(worktreeId)
    const row = snapshot?.tabs.find(
      (candidate): candidate is RuntimeMobileSessionTerminalTab =>
        candidate.type === 'terminal' &&
        candidate.parentTabId === tabId &&
        candidate.leafId === leafId
    )
    // Why: a renderer that lists the tab republishes its own snapshot once it drops the pane.
    if (!snapshot || !row || records.windowTabs.has(tabId)) {
      return
    }
    const binding = (tab: RuntimeMobileSessionTerminalTab) =>
      tab.ptyId ?? tab.parentLayout?.ptyIdsByLeafId?.[leafId] ?? ''
    const ptyId = binding(row)
    // A refresh can copy the original row while it still lags the live handle.
    const original = stop?.row
    const unchanged =
      original && ptyId === binding(original) && row.incarnationId === original.incarnationId
    const expected = unchanged ? undefined : stop?.terminal
    if (
      (stop && !stop.canStop()) ||
      (expected && ptyId && ptyId !== expected.ptyId) ||
      (expected && row.incarnationId && row.incarnationId !== expected.incarnationId)
    ) {
      throw new Error('terminal_pane_owner_changed')
    }
    const proof = tabEdits.sessionRowTerminals.retirementProofOf(worktreeId, row)
    const retired = retireTerminalSurfacesFromSnapshot({
      snapshot,
      ptyId,
      exactSurfaces: [{ parentTabId: tabId, leafId }],
      exactOnly: true,
      ...(proof ? { retirementProofs: [proof] } : {})
    })
    if (retired) {
      tabs.storeMobileSessionSnapshot(worktreeId, retired.snapshot)
      tabs.notifyMobileSessionTabsChanged(worktreeId)
    }
  }
}
