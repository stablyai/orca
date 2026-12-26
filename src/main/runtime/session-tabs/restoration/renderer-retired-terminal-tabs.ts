import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { terminalLayoutContainsLeaf } from '../../../../shared/workspace-session/workspace-session-pane-ownership'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { terminalIsOfTab } from '../../session-lifecycle/close/closed-tab-terminal'
import { getMobileSessionSnapshotTabIdentityKeys } from '../../session-lifecycle/projection/mobile-session-tab-merge'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { PtyPane } from '../../terminal/surface/pty-pane-query'

export type RendererRetiredTerminalTabsHost = {
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
  isTerminalCreatePending(worktreeId: string, tabId: string): boolean
  hasLiveRuntimeOwnedPty(worktreeId: string, tab: RuntimeMobileSessionTerminalTab): boolean
  clearRuntimeOwnership(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    parentTabId: string
  ): void
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  paneOf(pty: RuntimePtyWorktreeRecord): PtyPane
  setPairedRendererOwnership(ptyId: string, owned: boolean): void
}

/** Terminal tabs and panes the window has durably closed though a stored snapshot still lists them. */
export class RendererRetiredTerminalTabs {
  constructor(private readonly host: RendererRetiredTerminalTabsHost) {}

  // Why: omitted from the renderer's publication AND from persistence = durably closed; a create in flight is not.
  list(
    incoming: RuntimeMobileSessionTabsSnapshot,
    existing: RuntimeMobileSessionTabsSnapshot
  ): { tab: RuntimeMobileSessionTerminalTab; scope: 'tab' | 'leaf' }[] {
    const session = this.host.getWorkspaceSession(existing.worktree)
    const persistedTabs = session?.tabsByWorktree?.[existing.worktree]
    if (!session || !persistedTabs) {
      return []
    }
    const persistedTabsById = new Map(persistedTabs.map((tab) => [tab.id, tab]))
    const incomingIds = new Set(
      incoming.tabs.flatMap((tab) => getMobileSessionSnapshotTabIdentityKeys(tab))
    )
    const retired: { tab: RuntimeMobileSessionTerminalTab; scope: 'tab' | 'leaf' }[] = []
    for (const tab of existing.tabs) {
      if (
        tab.type !== 'terminal' ||
        this.host.isTerminalCreatePending(existing.worktree, tab.parentTabId) ||
        getMobileSessionSnapshotTabIdentityKeys(tab).some((id) => incomingIds.has(id))
      ) {
        continue
      }
      const persistedParent = persistedTabsById.get(tab.parentTabId)
      if (!persistedParent) {
        retired.push({ tab, scope: 'tab' })
        continue
      }
      const layout = session.terminalLayoutsByTabId?.[tab.parentTabId]
      const persistedIds = new Set(
        [persistedParent.ptyId, ...Object.values(layout?.ptyIdsByLeafId ?? {})].filter(
          (id): id is string => typeof id === 'string'
        )
      )
      if (
        layout &&
        !layout.ptyIdsByLeafId?.[tab.leafId] &&
        !terminalLayoutContainsLeaf(layout.root, tab.leafId) &&
        !getMobileTerminalLeafPtyIds(tab).some((id) => persistedIds.has(id))
      ) {
        retired.push({ tab, scope: 'leaf' })
      }
    }
    return retired
  }

  releaseOwnership(
    incoming: RuntimeMobileSessionTabsSnapshot,
    existing: RuntimeMobileSessionTabsSnapshot | undefined
  ): void {
    // First renderer frames after restart must prune disk-hydrated retired tabs too (STA-4897).
    if (!existing) {
      return
    }
    for (const { tab, scope } of this.list(incoming, existing)) {
      if (
        !this.host.hasLiveRuntimeOwnedPty(existing.worktree, tab) &&
        !this.ownsTerminalMainClosed(existing.worktree, tab)
      ) {
        continue
      }
      if (scope === 'tab') {
        this.host.clearRuntimeOwnership(existing.worktree, existing, tab.parentTabId)
        continue
      }
      for (const ptyId of getMobileTerminalLeafPtyIds(tab)) {
        const pty = this.host.getPty(ptyId)
        if (
          pty?.worktreeId === existing.worktree &&
          terminalIsOfTab(this.host.paneOf(pty).tabId, tab.parentTabId)
        ) {
          pty.runtimeSessionOwned = false
          this.host.setPairedRendererOwnership(ptyId, false)
        }
      }
    }
  }

  /** Whether main's close left a live, owned terminal of the row in no pane. */
  private ownsTerminalMainClosed(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab
  ): boolean {
    return getMobileTerminalLeafPtyIds(tab).some((ptyId) => {
      const pty = this.host.getPty(ptyId)
      return (
        pty?.worktreeId === worktreeId &&
        pty.connected &&
        pty.runtimeSessionOwned &&
        this.host.paneOf(pty).tabId === null
      )
    })
  }
}

function getMobileTerminalLeafPtyIds(tab: RuntimeMobileSessionTerminalTab): string[] {
  return [tab.ptyId, tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId]].filter(
    (id): id is string => typeof id === 'string'
  )
}
