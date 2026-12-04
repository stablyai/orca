import type { AppState } from '@/store/types'
import { isLiveEntry, isViewEntry } from '@/store/slices/ui/workspace-navigation-history'

type QuickFlipCatalog = Pick<
  AppState,
  'folderWorkspaces' | 'worktreesByRepo' | 'worktreeNavHistory' | 'worktreeNavHistoryIndex'
>

/** The most recent live workspace before `activeWorkspaceId`, skipping pages; null when there is none. */
export function findQuickFlipWorkspaceId(
  state: QuickFlipCatalog,
  activeWorkspaceId: string
): string | null {
  for (let i = state.worktreeNavHistoryIndex; i >= 0; i--) {
    const entry = state.worktreeNavHistory[i]
    if (!isViewEntry(entry) && entry !== activeWorkspaceId && isLiveEntry(entry, state)) {
      return entry
    }
  }
  return null
}
