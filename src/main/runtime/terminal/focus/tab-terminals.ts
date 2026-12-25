import type {
  RuntimePtyWorktreeRecord,
  RuntimeLeafRecord
} from '../records/runtime-terminal-state-records'
import type { PtyPaneOf } from '../surface/pty-pane-query'

export type TabTerminalsHost = {
  getPtys(): ReadonlyMap<string, RuntimePtyWorktreeRecord>
  getLeaves(): ReadonlyMap<string, RuntimeLeafRecord>
  tabWorkspaceOf(pty: RuntimePtyWorktreeRecord): string
  captureTerminalPaneReader(): PtyPaneOf
}

/** The terminals running in each tab of a workspace. */
export class TabTerminals {
  constructor(private readonly host: TabTerminalsHost) {}

  ptyIdsOf(worktreeId: string, tabId: string): string[] {
    return [...(this.ptyIdsByTab(worktreeId, tabId).get(tabId) ?? [])]
  }

  /** One pass over PTYs and leaves; `onlyTabId` keeps a single-tab close from grouping the rest. */
  ptyIdsByTab(worktreeId: string, onlyTabId?: string): Map<string, Set<string>> {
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
    for (const pty of this.host.getPtys().values()) {
      if (pty.connected && this.host.tabWorkspaceOf(pty) === worktreeId) {
        paneOf ??= this.host.captureTerminalPaneReader()
        add(paneOf(pty).tabId, pty.ptyId)
      }
    }
    for (const leaf of this.host.getLeaves().values()) {
      if (leaf.worktreeId === worktreeId && leaf.ptyId) {
        add(leaf.tabId, leaf.ptyId)
      }
    }
    return byTab
  }
}
