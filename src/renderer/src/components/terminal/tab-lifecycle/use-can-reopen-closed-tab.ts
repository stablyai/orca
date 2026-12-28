import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import {
  ACTIVE_OWNER_FIELDS,
  OWNER_FIELDS
} from '@/runtime/sync-runtime-graph/catalog-owner-equality'
import { hasClosedTabToReopen } from '@/store/slices/tabs/recently-closed-tabs'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { lastWorkspaceInHistory } from './reopen-closed-workspace-tab'

/** For the pages shown with no workspace open: asks about the workspace that was left. */
export function useCanReopenLastClosedTab(): boolean {
  const leftWorktreeId = useAppStoreFields(
    ['worktreeNavHistory', 'worktreeNavHistoryIndex', 'folderWorkspaces', 'worktreesByRepo'],
    lastWorkspaceInHistory
  )
  return useCanReopenClosedTab(leftWorktreeId)
}

export function useCanReopenClosedTab(worktreeId: string | null): boolean {
  return useAppStoreFields(
    [
      ...OWNER_FIELDS,
      ...ACTIVE_OWNER_FIELDS,
      'recentlyClosedTabKindsByWorktree',
      'recentlyClosedTerminalTabsByWorktree',
      'recentlyClosedBrowserTabsByWorktree',
      'recentlyClosedEditorTabsByWorktree',
      'recentlyClosedChatTabsByWorktree',
      'unifiedTabsByWorktree'
    ],
    (s) =>
      worktreeId !== null &&
      (hasClosedTabToReopen(s, worktreeId) ||
        // A paired server keeps its own closed tabs, which this window cannot see.
        Boolean(runtimeEnvironmentIdUnlessTwin(s, worktreeId)))
  )
}
