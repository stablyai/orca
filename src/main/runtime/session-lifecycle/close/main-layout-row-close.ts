import type { TerminalStop } from './closed-tab-terminal'
import {
  NO_STOP,
  type ExplicitClosePtyStops
} from '../../session-tabs/terminal-retirement/explicit-terminal-close-pty-stops'
import type { MainSurfacePublisher } from '../../terminal/surface/main-terminal-surface-publisher'
import { terminalTreeHasLeaf } from '#shared/workspace-layout/terminal-surfaces/terminal-tab-close'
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
  stop: ExplicitClosePtyStops['stop']
  whileClosing: MainLayoutCloseHost['whileClosing']
  getSession(worktreeId: string): WorkspaceSessionState | null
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
    },
    expected?: TerminalStop & { stillCurrent: (wholeTab: boolean) => boolean }
  ): Promise<MainLayoutClose | 'stale-terminal' | null> {
    const surfaces = this.host.getMainSurfaces()
    if (!surfaces?.ownsWorkspace(worktreeId)) {
      return null
    }
    // The write may release this PTY or publish its successor before the stop runs.
    const approved = expected && {
      row,
      proof: this.host.retirementProofOf(worktreeId, { ...row, ptyId: expected.terminal.ptyId })
    }
    let stale = false
    const close = await closeInMainLayout(
      {
        panesOfTab: (id) => surfaces.panesOfTab(id),
        applyLayoutCommand: (command, run) => {
          if (!expected) {
            return this.host.applyLayoutCommand(command, run)
          }
          // A queued layout write can run after a restart or a new split.
          return this.host.applyLayoutCommand(command, {
            admit: (partitions) => {
              const panes = surfaces.panesOfTab(row.parentTabId)
              const pane = panes.find((candidate) => candidate.leafId === expected.terminal.leafId)
              const whole = command.type === 'closeTabs'
              if (!pane) {
                // The first close may still be retiring its row after the layout write.
                const { parentTabId, leafId } = row
                const rows = this.host.getRows(worktreeId)
                stale =
                  (whole && panes.length > 0) ||
                  !partitions?.length ||
                  partitions.some((session) =>
                    whole
                      ? session.tabsByWorktree[worktreeId]?.some((tab) => tab.id === parentTabId)
                      : terminalTreeHasLeaf(
                          session.terminalLayoutsByTabId[parentTabId]?.root,
                          leafId
                        )
                  ) ||
                  !rows ||
                  rows.tabs.some(
                    (tab) =>
                      tab.type === 'terminal' &&
                      tab.parentTabId === parentTabId &&
                      (whole || tab.leafId === leafId) &&
                      (tab !== row || !expected.stillCurrent(whole))
                  )
                return false
              }
              stale =
                (pane.ptyId !== null && pane.ptyId !== expected.terminal.ptyId) ||
                (whole && panes.length !== 1) ||
                !expected.stillCurrent(whole)
              return !stale && (run?.admit?.(partitions) ?? true)
            }
          })
        },
        stop: async (ptyIds, addressed) => {
          if (!expected) {
            return this.host.stop(ptyIds, addressed)
          }
          if (!expected.canStop()) {
            return NO_STOP
          }
          const { ptyId, incarnationId } = expected.terminal
          return ptyId ? this.host.stop([ptyId], ptyId, new Map([[ptyId, incarnationId]])) : NO_STOP
        },
        whileClosing: this.host.whileClosing,
        remoteSessionIdOf: (id) => this.host.getSession(worktreeId)?.remoteSessionIdsByTabId?.[id]
      },
      {
        worktreeId,
        tabId: row.parentTabId,
        leafId: row.leafId,
        wholeTab: row.id !== tabId,
        addressedPtyId: expected?.terminal.ptyId,
        force: options.force,
        // A terminal-gone lifecycle echo does not authorize termination.
        stopEnded:
          options.localPtyTeardownOwnedExternally !== true &&
          (options.reason === undefined || options.reason === 'user'),
        recordClose: options.reason ?? 'user'
      }
    )
    if (stale) {
      return 'stale-terminal'
    }
    if (close) {
      this.retireRows(worktreeId, row.parentTabId, close.closesTab ? null : row.leafId, approved)
    }
    return close
  }

  /** Retire rows immediately: window snapshots and exiting SSH registrations lag main's close. leafId=null retires the tab. Interim until main merges layout per commit. */
  private retireRows(
    worktreeId: string,
    tabId: string,
    leafId: string | null,
    approved?: {
      row: RuntimeMobileSessionTerminalTab
      proof: RuntimeMobileSessionRetiredTerminalSurface | null
    }
  ): void {
    let snapshot = this.host.getRows(worktreeId)
    const rows = (snapshot?.tabs ?? []).filter(
      (candidate): candidate is RuntimeMobileSessionTerminalTab =>
        candidate.type === 'terminal' &&
        candidate.parentTabId === tabId &&
        (!approved ||
          candidate === approved.row ||
          (candidate.leafId === approved.row.leafId &&
            candidate.ptyId === approved.proof?.ptyId &&
            candidate.incarnationId != null &&
            candidate.incarnationId === approved.proof?.incarnationId)) &&
        (leafId === null || candidate.leafId === leafId)
    )
    for (const row of rows) {
      const proof = approved
        ? approved.proof
        : snapshot && this.host.retirementProofOf(worktreeId, row)
      const retired =
        snapshot &&
        retireTerminalSurfacesFromSnapshot({
          snapshot,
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
