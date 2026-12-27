import { useAppStoreFields } from '@/store/use-app-store-keys'
import { hasClosedTabToReopen } from '@/store/slices/tabs/recently-closed-tabs'

export function useHasClosedTabToReopen(worktreeId: string | null): boolean {
  return useAppStoreFields(
    [
      'recentlyClosedTabKindsByWorktree',
      'recentlyClosedTerminalTabsByWorktree',
      'recentlyClosedBrowserTabsByWorktree',
      'recentlyClosedEditorTabsByWorktree',
      'recentlyClosedChatTabsByWorktree',
      'unifiedTabsByWorktree'
    ],
    (s) => worktreeId !== null && hasClosedTabToReopen(s, worktreeId)
  )
}
