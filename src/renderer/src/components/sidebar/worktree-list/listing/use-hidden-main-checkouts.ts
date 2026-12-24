import { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { withWorkspaceActivityStamps } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { ProjectOrderBy } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getHiddenMainCheckouts } from '../../../../../../shared/sidebar-list/selection/hidden-main-checkouts'

/** Main checkouts the row filters dropped; they hold their project's chats, so their activity still ranks it. */
export function useHiddenMainCheckouts(
  repos: readonly Repo[],
  visibleWorktrees: readonly Worktree[],
  defaultHostId: ExecutionHostId
): Worktree[] {
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  return useMemo(
    () => getHiddenMainCheckouts({ repos, worktreesByRepo, visibleWorktrees }, defaultHostId),
    [repos, visibleWorktrees, worktreesByRepo, defaultHostId]
  )
}

/** Visible rows, then the hidden checkouts; under Recent order with their live activity stamps. */
export function useProjectRecencyRows(
  visibleWorktrees: Worktree[],
  hiddenMainCheckouts: Worktree[],
  projectOrderBy: ProjectOrderBy
): Worktree[] {
  // The rows' own sort trigger: coalesced, and quiet for the active workspace's terminal side effects.
  const settledSortEpoch = useAppStoreKey('settledSortEpoch')
  return useMemo(() => {
    const rows = [...visibleWorktrees, ...hiddenMainCheckouts]
    return projectOrderBy === 'recent' ? stampRowsAt(settledSortEpoch, rows) : rows
  }, [visibleWorktrees, hiddenMainCheckouts, projectOrderBy, settledSortEpoch])
}

/** Stamps live in a table mutated in place, so the epoch, not their identity, says when to reread them. */
function stampRowsAt(_settledSortEpoch: number, rows: Worktree[]): Worktree[] {
  return withWorkspaceActivityStamps(rows, useAppStore.getState())
}
