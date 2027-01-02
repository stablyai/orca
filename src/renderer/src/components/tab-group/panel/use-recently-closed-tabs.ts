import { useMemo } from 'react'
import {
  ACTIVE_OWNER_FIELDS,
  OWNER_FIELDS
} from '@/runtime/sync-runtime-graph/catalog-owner-equality'
import {
  listRecentlyClosedTabs,
  type RecentlyClosedTab
} from '@/store/slices/tabs/recently-closed-tab-list'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'

const NONE: RecentlyClosedTab[] = []

/** Keeps the last list while it holds the same tabs, so unrelated tab changes do not re-render. */
function stableListSelector(
  worktreeId: string
): (state: Parameters<typeof listRecentlyClosedTabs>[0]) => RecentlyClosedTab[] {
  let last = NONE
  return (state) => {
    const next = listRecentlyClosedTabs(state, worktreeId)
    if (
      next.length !== last.length ||
      next.some((tab, index) => tab.closed !== last[index]?.closed)
    ) {
      last = next
    }
    return last
  }
}

/** Empty, without subscribing, while disabled. */
export function useRecentlyClosedTabs(worktreeId: string, enabled = true): RecentlyClosedTab[] {
  const selector = useMemo(() => stableListSelector(worktreeId), [worktreeId])
  return useAppStoreFieldsWhen(
    enabled,
    [
      ...OWNER_FIELDS,
      ...ACTIVE_OWNER_FIELDS,
      'recentlyClosedChatTabsByWorktree',
      'recentlyClosedTerminalTabsByWorktree',
      'recentlyClosedBrowserTabsByWorktree',
      'recentlyClosedEditorTabsByWorktree',
      'unifiedTabsByWorktree',
      'openFiles'
    ],
    selector,
    NONE
  )
}
