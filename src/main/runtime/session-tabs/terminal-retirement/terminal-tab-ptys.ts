import type { PtyPaneOf } from '../../terminal/surface/pty-pane-query'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

export type TerminalTabPtyHost = {
  getPtys(): Iterable<RuntimePtyWorktreeRecord>
  /** The window graph's panes. */
  getLeaves(): Iterable<{ worktreeId: string; tabId: string; ptyId: string | null }>
  /** The workspace whose tab list holds the terminal. */
  tabWorkspaceOf(pty: RuntimePtyWorktreeRecord): string
  captureTerminalPaneReader(): PtyPaneOf
}

/** Every PTY a tab holds, from main's records and the window's graph: what closing it must stop. */
export class TerminalTabPtys {
  constructor(private readonly host: TerminalTabPtyHost) {}

  ofTab(worktreeId: string, tabId: string): string[] {
    return [...(this.byTab(worktreeId, tabId).get(tabId) ?? [])]
  }

  /** One pass over PTYs and leaves; `onlyTabId` keeps a single-tab close from grouping the rest. */
  byTab(worktreeId: string, onlyTabId?: string): Map<string, Set<string>> {
    const byTab = new Map<string, Set<string>>()
    const add = (tabId: string | null | undefined, ptyId: string): void => {
      if (!tabId || (onlyTabId !== undefined && tabId !== onlyTabId)) {
        return
      }
      const ptyIds = byTab.get(tabId) ?? new Set<string>()
      ptyIds.add(ptyId)
      byTab.set(tabId, ptyIds)
    }
    // One lookup captured on first use: per-PTY `paneOfPty` would scan every main leaf for each PTY.
    let paneOf: PtyPaneOf | undefined
    for (const pty of this.host.getPtys()) {
      if (pty.connected && this.host.tabWorkspaceOf(pty) === worktreeId) {
        paneOf ??= this.host.captureTerminalPaneReader()
        add(paneOf(pty).tabId, pty.ptyId)
      }
    }
    for (const leaf of this.host.getLeaves()) {
      if (leaf.worktreeId === worktreeId && leaf.ptyId) {
        add(leaf.tabId, leaf.ptyId)
      }
    }
    return byTab
  }
}
