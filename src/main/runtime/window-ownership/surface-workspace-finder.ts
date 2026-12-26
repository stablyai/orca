import type { WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import type { MobileSessionSnapshotsByWorktree } from '../session-tabs/publication/mobile-session-snapshots-by-worktree'
import type { SessionTabListsDeps } from '../session-tabs/publication/session-tab-lists-contract'
import {
  defaultWorkspaceSessionHostIds,
  findRuntimeWorkspaceForBrowserPage,
  findRuntimeWorkspaceForPty,
  findRuntimeWorkspaceForTab,
  type RuntimeSurfaceWorkspaceIndex
} from './runtime-surface-workspace-lookup'

/** Names the workspace that holds a tab, a terminal or a browser page. */
export class SurfaceWorkspaceFinder {
  constructor(
    private readonly deps: Pick<SessionTabListsDeps, 'host' | 'records' | 'catalog' | 'layout'>,
    private readonly tabLists: MobileSessionSnapshotsByWorktree
  ) {}

  ofTab(tabId: string): WorkspaceIdentity | null {
    return findRuntimeWorkspaceForTab(this.currentIndex(), tabId)
  }

  ofPty(ptyId: string): WorkspaceIdentity | null {
    return findRuntimeWorkspaceForPty(this.currentIndex(), ptyId)
  }

  ofBrowserPage(browserPageId: string): WorkspaceIdentity | null {
    return findRuntimeWorkspaceForBrowserPage(this.currentIndex(), browserPageId)
  }

  // Read for each lookup: a graph install replaces the tab and leaf maps.
  private currentIndex(): RuntimeSurfaceWorkspaceIndex {
    const { host, records, catalog, layout } = this.deps
    return {
      resolveWorkspaceIdentity: (id, hostHint) => catalog.resolveWorkspaceIdentity(id, hostHint),
      tabs: records.windowTabs,
      leaves: records.leaves,
      ptysById: records.ptysById,
      mobileSessionTabsByWorktree: this.tabLists,
      getHostIds: () => defaultWorkspaceSessionHostIds(host.store?.getWorkspaceSessionHostIds?.()),
      readLayoutPartition: (hostId) => layout.workspaceLayoutReads.readPartition(hostId)
    }
  }
}
