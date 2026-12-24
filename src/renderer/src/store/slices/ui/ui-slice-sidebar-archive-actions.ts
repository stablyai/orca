import type { UISlice } from './ui-slice-contract'
import { updateSidebarArchive } from '../../../../../shared/sidebar-list/selection/sidebar-archive'
import type { AppStoreSet } from '../../types'

export function createSidebarArchiveActions(set: AppStoreSet): Partial<UISlice> {
  return {
    sidebarArchivedWorkspaceKeys: [],
    setWorkspacesArchivedInSidebar: (worktrees, archived) =>
      set(({ sidebarArchivedWorkspaceKeys: keys }) => ({
        sidebarArchivedWorkspaceKeys: updateSidebarArchive(keys, worktrees, archived)
      })),
    showArchivedWorkspaces: false,
    setShowArchivedWorkspaces: (show) => set({ showArchivedWorkspaces: show })
  }
}
