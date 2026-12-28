import type { MainSurfacePublisher } from '../../terminal/surface/main-terminal-surface-publisher'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSessionTabCloseReason,
  RuntimeMobileSessionRetiredTerminalSurface
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  closeInMainLayout,
  type MainLayoutCloseHost,
  type MainLayoutClose
} from '../../session-tabs/layout/main-layout-close-command'
import { retireTerminalSurfacesFromSnapshot } from '../../terminal/surface/mobile-session-terminal-retirement'

export type MainLayoutRowCloseHost = {
  getMainSurfaces(): Pick<MainSurfacePublisher, 'ownsWorkspace' | 'panesOfTab'> | null
  applyLayoutCommand: MainLayoutCloseHost['applyLayoutCommand']
  stop: MainLayoutCloseHost['stop']
  whileClosing: MainLayoutCloseHost['whileClosing']
  getSession(worktreeId: string): WorkspaceSessionState | null
  shouldEqualizeSplits(): boolean
  shouldEqualizeWorkspaceSplits(): boolean
  getRows(worktreeId: string): RuntimeMobileSessionTabsSnapshot | undefined
  storeRows(worktreeId: string, rows: RuntimeMobileSessionTabsSnapshot): void
  notifyRowsChanged(worktreeId: string): void
  retirementProofOf(
    worktreeId: string,
    row: RuntimeMobileSessionTerminalTab
  ): RuntimeMobileSessionRetiredTerminalSurface | null
}

/** Closes a listed terminal row through main's layout, in the workspaces main owns. */
export class MainLayoutRowClose {
  constructor(private readonly host: MainLayoutRowCloseHost) {}

  /** Close parent::leaf as a pane or parent as a tab; null falls back for workspaces/rows main does not own. */
  async close(
    worktreeId: string,
    tabId: string,
    row: RuntimeMobileSessionTerminalTab,
    options: {
      force?: boolean
      reason?: RuntimeSessionTabCloseReason
      localPtyTeardownOwnedExternally?: boolean
    }
  ): Promise<MainLayoutClose | null> {
    const surfaces = this.host.getMainSurfaces()
    if (!surfaces?.ownsWorkspace(worktreeId)) {
      return null
    }
    const equalize = row.id === tabId && this.host.shouldEqualizeSplits()
    const close = await closeInMainLayout(
      {
        panesOfTab: (id) => surfaces.panesOfTab(id),
        applyLayoutCommand: (command) =>
          this.host.applyLayoutCommand(
            command.type === 'closePane' ? { ...command, equalize } : command
          ),
        stop: (ptyIds, addressed) => this.host.stop(ptyIds, addressed),
        whileClosing: this.host.whileClosing,
        remoteSessionIdOf: (id) => this.host.getSession(worktreeId)?.remoteSessionIdsByTabId?.[id]
      },
      {
        worktreeId,
        tabId: row.parentTabId,
        leafId: row.leafId,
        wholeTab: row.id !== tabId,
        force: options.force,
        // A terminal-gone lifecycle echo does not authorize termination.
        stopEnded:
          options.localPtyTeardownOwnedExternally !== true &&
          (options.reason === undefined || options.reason === 'user'),
        recordClose: options.reason ?? 'user'
      }
    )
    if (close) {
      this.retireRows(worktreeId, row.parentTabId, close.closesTab ? null : row.leafId, equalize)
    }
    return close
  }

  /** Retire rows immediately: window snapshots and exiting SSH registrations lag main's close. leafId=null retires the tab. Interim until main merges layout per commit. */
  private retireRows(
    worktreeId: string,
    tabId: string,
    leafId: string | null,
    equalize: boolean
  ): void {
    let snapshot = this.host.getRows(worktreeId)
    const rows = (snapshot?.tabs ?? []).filter(
      (candidate): candidate is RuntimeMobileSessionTerminalTab =>
        candidate.type === 'terminal' &&
        candidate.parentTabId === tabId &&
        (leafId === null || candidate.leafId === leafId)
    )
    for (const row of rows) {
      const proof = snapshot && this.host.retirementProofOf(worktreeId, row)
      const retired =
        snapshot &&
        retireTerminalSurfacesFromSnapshot({
          snapshot,
          equalize: leafId !== null && equalize,
          equalizeGroups: leafId === null && this.host.shouldEqualizeWorkspaceSplits(),
          ptyId: row.ptyId ?? row.parentLayout?.ptyIdsByLeafId?.[row.leafId] ?? '',
          exactSurfaces: [{ parentTabId: tabId, leafId: row.leafId }],
          exactOnly: true,
          ...(proof ? { retirementProofs: [proof] } : {})
        })
      snapshot = retired ? retired.snapshot : snapshot
    }
    if (snapshot && rows.length > 0) {
      this.host.storeRows(worktreeId, snapshot)
      this.host.notifyRowsChanged(worktreeId)
    }
  }
}
