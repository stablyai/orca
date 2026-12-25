import { resolveTerminalSessionWorktreeId } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { worktreeIdsEqual } from '#shared/worktree/id'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { LivePtyHandle } from '../../terminal/identity/terminal-handle-records'
import type {
  RuntimePtyWorktreeRecord,
  RuntimePtyTabCloseAuthority
} from '../../terminal/records/runtime-terminal-state-records'
import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import type { MobileTerminalSurfaces } from '../../terminal/view/mobile-terminal-surfaces'
import type { TerminalSplitSources } from '../../terminal/launch/terminal-split-sources'
import type { RuntimeMobileSessionCreateTerminalResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'

export type PtyTabCloseSurfacesHost = {
  getStore(): RuntimeStore | null
  getLivePty(handle: string): LivePtyHandle | null
  tabWorkspaceOf(pty: RuntimePtyWorktreeRecord): string
  getSessionHostIdsForTab(worktreeId: string, tabId: string): readonly WorkspaceSessionPartitionId[]
}

/** Proves that a terminal close still names the process and pane its caller saw. */
export class PtyTabCloseSurfaces {
  constructor(
    private readonly host: PtyTabCloseSurfacesHost,
    private readonly surfaces: MobileTerminalSurfaces,
    private readonly splitSources: TerminalSplitSources
  ) {}

  resolve(
    authority: RuntimePtyTabCloseAuthority
  ): { pty: RuntimePtyWorktreeRecord; surface: RuntimeMobileSessionCreateTerminalResult } | null {
    const live = this.host.getLivePty(authority.handle)
    if (
      !live ||
      live.pty.ptyId !== authority.ptyId ||
      live.pty.worktreeId !== authority.worktreeId ||
      live.record.worktreeId !== authority.worktreeId ||
      live.pty.incarnationId !== authority.incarnationId
    ) {
      return null
    }
    // Its tab is in its list: a teammate's own workspace for theirs.
    const list = this.host.tabWorkspaceOf(live.pty)
    const surface = this.surfaces.findForPty(list, authority.ptyId)
    if (!surface) {
      return null
    }
    const [hostId] = this.host.getSessionHostIdsForTab(list, surface.tab.parentTabId)
    const session = hostId ? (this.host.getStore()?.getWorkspaceSession?.(hostId) ?? null) : null
    const sessionWorktreeId = session ? resolveTerminalSessionWorktreeId(session, list) : null
    const persistedTab = sessionWorktreeId
      ? session?.tabsByWorktree[sessionWorktreeId]?.find(
          (tab) => tab.id === surface.tab.parentTabId
        )
      : undefined
    if (persistedTab && !worktreeIdsEqual(persistedTab.worktreeId, list)) {
      return null
    }
    const paneKey = makePaneKey(surface.tab.parentTabId, surface.tab.leafId)
    const persistedPtyId =
      session?.terminalLayoutsByTabId?.[surface.tab.parentTabId]?.ptyIdsByLeafId?.[
        surface.tab.leafId
      ] ?? null
    const persistedIncarnationId = session?.terminalPtyIncarnationsByPaneKey?.[paneKey] ?? null
    if (
      (persistedPtyId && persistedPtyId !== authority.ptyId) ||
      (persistedIncarnationId && persistedIncarnationId !== authority.incarnationId)
    ) {
      return null
    }
    if (
      !this.splitSources.resolve(list, surface.tab.parentTabId, surface.tab.leafId, authority.ptyId)
    ) {
      return null
    }
    return { pty: live.pty, surface }
  }
}
