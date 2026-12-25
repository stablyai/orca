// Main drops panes before terminal exit: release terminals still in the closed tab or now unbound, but retain those moved to another tab.
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

/** Whether the terminal belongs to the tab: main holds it there, or in no pane. */
export function terminalIsOfTab(heldTabId: string | null, parentTabId: string): boolean {
  return heldTabId === parentTabId || heldTabId === null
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
