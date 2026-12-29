import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { layoutContainsLeafId } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { isClosedPaneFenced } from '../../../persistence/terminal-topology/pane-ownership/closed-pane-binding-fence'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import type {
  TerminalPaneCloseTarget,
  TerminalSurfaceCloseTarget
} from '#shared/workspace-layout/terminal-surfaces/terminal-surface-close-target'
import {
  captureAgentLaunchPaneOwner,
  markAgentLaunchesClosedByUser
} from '../../../agent-launch/agent-launch-pane-attachment'
import { retireTerminalSurfacesFromSnapshot } from '../../terminal/surface/mobile-session-terminal-retirement'
import {
  resolveTerminalCloseTarget,
  type PaneCloseResolution
} from '../../terminal/surface/terminal-surface-close'
import type { ConfirmedStop } from './closed-tab-terminal'
import type { SavedTerminalClose } from './saved-terminal-close'
import type { SessionTabClosingDeps } from './session-tab-closing-contract'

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
  async close(
    worktreeId: string,
    target: TerminalPaneCloseTarget,
    stillCurrent = this.capturePane(worktreeId, target),
    stop?: ConfirmedStop
  ): Promise<void> {
    if (!stillCurrent()) {
      throw new Error('terminal_pane_owner_changed')
    }
    // An existing launch must see the close before it can spawn while the writer is busy.
    markAgentLaunchesClosedByUser(worktreeId, target)
    const equalize = this.deps.host.store?.getSettings().terminalEqualizeSplits !== false
    let committed = false
    const onClosed = () => {
      committed = true
    }
    try {
      await this.saved.close(
        worktreeId,
        target,
        { allowMissing: true, equalize },
        { canClose: stop?.canClose ?? stillCurrent, onClosed }
      )
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'workspace_session_unavailable') {
        throw error
      }
    }
    // The write may already have committed. Never retire a replacement published during the flush.
    if (stop ? !stop.canRetire() : !stillCurrent(committed)) {
      if (committed && !stop) {
        return
      }
      throw new Error('terminal_pane_owner_changed')
    }
    if (stop?.terminal.ptyId && stop.canStop()) {
      this.deps.ptyHost.ptyController?.kill(stop.terminal.ptyId)
    }
    // Exit may never arrive; leaf-addressed retirement and renderer exit handling are mutually idempotent.
    this.retireRow(worktreeId, target, equalize)
    const { window, host } = this.deps
    host.inputs.reconcileAgentStatusForEndedProcess?.([`${target.tabId}:${target.leafId}`])
    window
      .windowNotifierFor(worktreeId)
      ?.closeTerminalPane(
        target.tabId,
        target.leafId,
        worktreeId,
        equalize,
        ...(stop ? [stop.terminal] : [])
      )
  }

  /** A paired client's close of one pane: stops only that pane's process, commits only that pane. */
  async closeListed(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab,
    stillCurrent = this.capturePane(worktreeId, { tabId: tab.parentTabId, leafId: tab.leafId }),
    stop?: ConfirmedStop
  ): Promise<void> {
    const target: TerminalPaneCloseTarget = {
      kind: 'pane',
      tabId: tab.parentTabId,
      leafId: tab.leafId
    }
    if (stop) {
      return this.close(worktreeId, target, stillCurrent, stop)
    }
    if (!stillCurrent()) {
      throw new Error('terminal_pane_owner_changed')
    }
    const { records, ptyHost, tabs } = this.deps
    // Failed kill must not retain a pane the user explicitly closed.
    const pty = tabs.findPtyForMobileTerminalTab(worktreeId, tab)
    if (pty) {
      ptyHost.ptyController?.kill(pty.ptyId)
    } else if (
      !records.windowTabs.has(tab.parentTabId) &&
      tab.ptyId &&
      parseAppSshPtyId(tab.ptyId)
    ) {
      // Without renderer kill ownership, a dormant SSH pane's durable id is the stop authority.
      ptyHost.ptyController?.kill(tab.ptyId)
    }
    await this.close(worktreeId, target, stillCurrent)
  }

  // A queued close owns the original binding, not whatever later occupies the same leaf.
  capturePane(
    worktreeId: string,
    { tabId, leafId }: Pick<TerminalPaneCloseTarget, 'tabId' | 'leafId'>,
    requireEmpty = false
  ): (committed?: boolean) => boolean {
    const { host, records, sessions } = this.deps
    const paneKey = `${tabId}:${leafId}`
    const sameLaunch = captureAgentLaunchPaneOwner({ worktreeId, paneKey })
    const holders = () => (host.store ? sessions.sessionHostIdsOfTab(worktreeId, tabId) : [])
    const read = (id: ReturnType<typeof holders>[number]) => {
      const session = host.store?.getWorkspaceSession(id)
      const layout = session?.terminalLayoutsByTabId[tabId]
      // A lone pane may have only a tab-level reconnect binding.
      const root = layout?.root
      const saved =
        requireEmpty && (!root || (root.type === 'leaf' && root.leafId === leafId))
          ? (session?.remoteSessionIdsByTabId?.[tabId] ??
            session?.tabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)?.ptyId)
          : null
      return {
        ptyId: layout?.ptyIdsByLeafId?.[leafId] ?? saved,
        incarnationId: session?.terminalPtyIncarnationsByPaneKey?.[paneKey]
      }
    }
    const live = () => {
      const ptyId = records.leaves.get(records.getLeafKey(tabId, leafId))?.ptyId
      return { ptyId, incarnationId: ptyId && records.ptysById.get(ptyId)?.incarnationId }
    }
    const published = () => {
      const row = this.publishedRow(worktreeId, tabId, leafId)
      return {
        ptyId: row?.ptyId ?? row?.parentLayout?.ptyIdsByLeafId?.[leafId],
        incarnationId: row?.incarnationId
      }
    }
    // A slow holder can catch up to a binding another holder already knew.
    type Binding = { ptyId?: string | null; incarnationId?: string | null }
    const owners = new Map<string, Set<string>>()
    const stamps = new Set<string>()
    for (const { ptyId, incarnationId } of [live(), published(), ...holders().map(read)]) {
      if (incarnationId) {
        stamps.add(incarnationId)
      }
      if (ptyId) {
        const known = owners.get(ptyId) ?? new Set<string>()
        if (incarnationId) {
          known.add(incarnationId)
        }
        owners.set(ptyId, known)
      }
    }
    if (requireEmpty && (owners.size || stamps.size)) {
      return () => false
    }
    const retained = ({ ptyId, incarnationId }: Binding) => {
      if (!ptyId) {
        return !incarnationId || stamps.has(incarnationId)
      }
      const known = owners.get(ptyId)
      if (!known) {
        return false
      }
      // An older host can supply the original PTY's incarnation only on the follow-up read.
      if (incarnationId && !known.size) {
        known.add(incarnationId)
        stamps.add(incarnationId)
      }
      return !incarnationId || known.has(incarnationId)
    }
    // A reservation after removal cannot start unless a layout has reclaimed this pane.
    const stillRemoved = () =>
      isClosedPaneFenced(paneKey) &&
      !holders().some((id) =>
        layoutContainsLeafId(
          host.store?.getWorkspaceSession(id)?.terminalLayoutsByTabId[tabId]?.root ?? null,
          leafId
        )
      )
    return (committed = false) =>
      (sameLaunch() || (committed && stillRemoved())) &&
      retained(live()) &&
      retained(published()) &&
      holders().every((id) => retained(read(id)))
  }

  private publishedRow(worktreeId: string, tabId: string, leafId: string) {
    return this.deps.tabs.mobileSessionTabsByWorktree
      .get(worktreeId)
      ?.tabs.find(
        (row): row is RuntimeMobileSessionTerminalTab =>
          row.type === 'terminal' && row.parentTabId === tabId && row.leafId === leafId
      )
  }

  private retireRow(
    worktreeId: string,
    { tabId, leafId }: TerminalPaneCloseTarget,
    equalize: boolean
  ): void {
    const { records, tabs, tabEdits } = this.deps
    const snapshot = tabs.mobileSessionTabsByWorktree.get(worktreeId)
    const row = this.publishedRow(worktreeId, tabId, leafId)
    // Why: a renderer that lists the tab republishes its own snapshot once it drops the pane.
    if (!snapshot || !row || records.windowTabs.has(tabId)) {
      return
    }
    const proof = tabEdits.sessionRowTerminals.retirementProofOf(worktreeId, row)
    const retired = retireTerminalSurfacesFromSnapshot({
      snapshot,
      ptyId: row.ptyId ?? row.parentLayout?.ptyIdsByLeafId?.[leafId] ?? '',
      equalize,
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
