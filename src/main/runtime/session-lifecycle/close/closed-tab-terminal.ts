// Main drops panes before terminal exit: release terminals still in the closed tab or now unbound, but retain those moved to another tab.
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  SessionTabCloseTerminal,
  TerminalCloseMatch
} from '#shared/workspace-layout/terminal-surfaces/terminal-tab-close'
import { mobileTerminalTabPaneKey } from '../projection/mobile-terminal-tab-pane-key'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

/** Whether the terminal belongs to the tab: main holds it there, or in no pane. */
export function terminalIsOfTab(heldTabId: string | null, parentTabId: string): boolean {
  return heldTabId === parentTabId || heldTabId === null
}

export type TerminalStop = { terminal: TerminalCloseMatch; canStop: () => boolean }

// The layout write can release the pane, move its PTY to another tab, or admit a successor.
export function captureTerminalStop(
  records: TerminalRecords,
  tabId: string,
  terminal: TerminalCloseMatch | undefined,
  handle: SessionTabCloseTerminal | undefined
): TerminalStop | undefined {
  if (!terminal) {
    return undefined
  }
  const { ptyId, leafId } = terminal
  const original = ptyId && records.ptysById.get(ptyId)
  const paneKey = mobileTerminalTabPaneKey({ parentTabId: tabId, leafId })
  return {
    terminal,
    canStop() {
      const leaf = records.leaves.get(records.getLeafKey(tabId, leafId))
      if (ptyId === null) {
        return !leaf?.ptyId && !leaf?.connected && !records.getPtyRecordForPaneKey(paneKey)
      }
      if ((leaf?.ptyId && leaf.ptyId !== ptyId) || (terminal.dormant && leaf?.connected)) {
        return false
      }
      const owner = records.ptysById.get(ptyId)
      if (!owner) {
        return true
      }
      const pane = records.paneOfPty(owner)
      if (
        owner.worktreeId !== terminal.worktreeId ||
        (terminal.dormant && owner.connected) ||
        !terminalIsOfTab(pane.tabId, tabId) ||
        (pane.paneKey && pane.paneKey !== paneKey) ||
        (pane.tabId === null && owner.worktreeInferredFromCwd)
      ) {
        return false
      }
      // Pin a late registration only to the same record and handle.
      if (terminal.incarnationId == null && typeof handle === 'string') {
        const live = records.handleByPtyId.get(ptyId) ?? records.terminalHandles.findForPty(ptyId)
        if (owner !== original || live !== handle) {
          return false
        }
        terminal.incarnationId = owner.incarnationId
      }
      return owner.incarnationId === terminal.incarnationId
    }
  }
}

/** Capture the tab's terminals before close drops their panes; a row with none captured is looked up when asked. */
export function liveTerminalsOfTab(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  parentTabId: string,
  find: (row: RuntimeMobileSessionTerminalTab) => RuntimePtyWorktreeRecord | null
): (row: RuntimeMobileSessionTerminalTab) => RuntimePtyWorktreeRecord | null {
  const live = new Map<string, RuntimePtyWorktreeRecord | null>()
  for (const row of snapshot.tabs) {
    if (row.type === 'terminal' && row.parentTabId === parentTabId) {
      live.set(row.id, find(row))
    }
  }
  return (row) => live.get(row.id) ?? find(row)
}
