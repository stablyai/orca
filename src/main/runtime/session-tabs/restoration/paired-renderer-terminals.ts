import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { worktreeIdsEqual } from '#shared/worktree/id'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { PtyPaneOf } from '../../terminal/surface/pty-pane-query'

type PairedRendererTerminalHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  paneOfPty: PtyPaneOf
  getSnapshot(worktreeId: string): RuntimeMobileSessionTabsSnapshot | undefined
  storeSnapshot(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot): void
  publishTerminal(
    worktreeId: string,
    pty: RuntimePtyWorktreeRecord,
    options: {
      tabId: string
      leafId: string
      title: null
      activate: false
      selectIfNoActiveTab: false
      notify: boolean | undefined
    }
  ): void
}

/** The terminals a paired client's window opened here, kept in the tab lists while they run. */
export class PairedRendererTerminals {
  private readonly owned = new Set<string>()

  constructor(private readonly host: PairedRendererTerminalHost) {}

  get ptyIds(): ReadonlySet<string> {
    return this.owned
  }

  setOwned(ptyId: string, owned: boolean): void {
    if (owned) {
      this.owned.add(ptyId)
    } else {
      this.owned.delete(ptyId)
    }
  }

  /** Lists again the live ones a tab list lost. */
  restoreLive(
    worktreeId: string | null,
    options: { missingSnapshotOnly?: boolean; notify?: boolean } = {}
  ): void {
    const createdSnapshots = new Set<string>()
    for (const ptyId of this.owned) {
      const pty = this.host.getPty(ptyId)
      const recorded = pty?.connected ? this.host.paneOfPty(pty) : null
      const tabId = recorded?.tabId
      if (
        !pty?.connected ||
        !recorded ||
        !tabId ||
        (worktreeId !== null && !worktreeIdsEqual(pty.worktreeId, worktreeId))
      ) {
        continue
      }
      const targetWorktreeId = worktreeId ?? pty.worktreeId
      const pane = parsePaneKey(recorded.paneKey ?? '')
      if (!pane || pane.tabId !== tabId) {
        continue
      }
      const existing = this.host.getSnapshot(targetWorktreeId)
      if (existing && options.missingSnapshotOnly && !createdSnapshots.has(targetWorktreeId)) {
        continue
      }
      if (
        existing?.tabs.some(
          (tab) =>
            tab.type === 'terminal' &&
            (tab.ptyId === pty.ptyId || (tab.parentTabId === tabId && tab.leafId === pane.leafId))
        )
      ) {
        continue
      }
      if (!existing) {
        createdSnapshots.add(targetWorktreeId)
        this.host.storeSnapshot(targetWorktreeId, {
          worktree: targetWorktreeId,
          publicationEpoch: `renderer-rescue:${Date.now().toString(36)}`,
          snapshotVersion: 0,
          activeGroupId: null,
          activeTabId: null,
          activeTabType: null,
          tabGroups: [],
          tabs: []
        })
      }
      this.host.publishTerminal(targetWorktreeId, pty, {
        tabId,
        leafId: pane.leafId,
        title: null,
        activate: false,
        selectIfNoActiveTab: false,
        notify: options.notify
      })
    }
  }
}
