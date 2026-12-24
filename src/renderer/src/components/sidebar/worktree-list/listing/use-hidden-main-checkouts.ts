import { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import {
  withFolderActivityStamps,
  withWorkspaceActivityStamps
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectOrderBy } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getHiddenMainCheckouts } from '../../../../../../shared/sidebar-list/selection/hidden-main-checkouts'

type RecencyRows = { worktrees: Worktree[]; folderWorkspaces: readonly FolderWorkspace[] }

/** Main checkouts the row filters dropped; they hold their project's chats, so their activity still ranks it. */
export function useHiddenMainCheckouts({
  repos,
  visibleWorktrees,
  repoOf,
  defaultHostId,
  hiddenDevices,
  botListed
}: Omit<Parameters<typeof getHiddenMainCheckouts>[0], 'worktreesByRepo'>): Worktree[] {
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  return useMemo(
    () =>
      getHiddenMainCheckouts({
        repos,
        worktreesByRepo,
        visibleWorktrees,
        repoOf,
        defaultHostId,
        hiddenDevices,
        botListed
      }),
    [repos, visibleWorktrees, worktreesByRepo, repoOf, defaultHostId, hiddenDevices, botListed]
  )
}

/** Visible rows, then the hidden checkouts, and the folders; under Recent order with their live activity stamps. */
export function useProjectRecencyRows(
  visibleWorktrees: Worktree[],
  hiddenMainCheckouts: Worktree[],
  folderWorkspaces: readonly FolderWorkspace[],
  projectOrderBy: ProjectOrderBy
): RecencyRows {
  // The rows' own sort trigger: coalesced, and quiet for the active workspace's terminal side effects.
  const settledSortEpoch = useAppStoreKey('settledSortEpoch')
  return useMemo(() => {
    const rows = { worktrees: [...visibleWorktrees, ...hiddenMainCheckouts], folderWorkspaces }
    return projectOrderBy === 'recent' ? stampRowsAt(settledSortEpoch, rows) : rows
  }, [visibleWorktrees, hiddenMainCheckouts, folderWorkspaces, projectOrderBy, settledSortEpoch])
}

/** Stamps live in a table mutated in place, so the epoch, not their identity, says when to reread them. */
function stampRowsAt(_settledSortEpoch: number, rows: RecencyRows): RecencyRows {
  const state = useAppStore.getState()
  return {
    worktrees: withWorkspaceActivityStamps(rows.worktrees, state),
    folderWorkspaces: withFolderActivityStamps(selectFolderWorkspaces(rows), state)
  }
}
