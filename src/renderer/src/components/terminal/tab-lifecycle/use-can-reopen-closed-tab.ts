import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import {
  ACTIVE_OWNER_FIELDS,
  OWNER_FIELDS
} from '@/runtime/sync-runtime-graph/catalog-owner-equality'
import { hasClosedTabToReopen } from '@/store/slices/tabs/recently-closed-tabs'
import { useAppStoreFields } from '@/store/use-app-store-keys'

export function useCanReopenClosedTab(worktreeId: string | null): boolean {
  const hasClosedTab = useAppStoreFields(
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
  // A paired server keeps its own closed tabs, which this window cannot see.
  const onServer = useAppStoreFields([...OWNER_FIELDS, ...ACTIVE_OWNER_FIELDS], (s) =>
    Boolean(runtimeEnvironmentIdUnlessTwin(s, worktreeId))
  )
  return hasClosedTab || onServer
}
