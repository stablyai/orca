import { selectGroupIdBehindStartPage } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'

/** The group whose new tabs come to the front over the page. */
export function useGroupIdBehindStartPage(enabled: boolean): string | null {
  return useAppStoreFieldsWhen(
    enabled,
    [
      'activeView',
      'activePendingCreationId',
      'pendingWorktreeCreations',
      'startPages',
      'activeWorktreeId',
      'activeGroupIdByWorktree',
      'groupsByWorktree'
    ],
    selectGroupIdBehindStartPage,
    null
  )
}
