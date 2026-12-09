import { useMemo } from 'react'
import type { SidebarFeedWindowExtras } from '../../../../src/shared/sidebar-list/sidebar-feed-extras'
import { inactiveWorkspaceClock } from '../../../../src/shared/workspace-view/inactive-workspace-visibility'
import { useNow } from '../../hooks/use-now'
import type { LastVisitedWorktreeOnHost } from '../../worktree/row-presentation/host-list-highlight'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { hasUnfinishedAgent } from '../../worktree/workspace-list/workspace-row-filtering'
import type { HostScreenState } from '../use-host-screen-state'

/** "Hide inactive"'s hourly clock; it ticks only while the filter is on. */
export function useInactiveWorkspaceNow(state: HostScreenState): number {
  const hideInactive = state.view.filters.hideInactiveWorkspaces
  return inactiveWorkspaceClock(hideInactive, useNow(10 * 60_000, hideInactive))
}

type InactiveFeedExtras = Pick<
  SidebarFeedWindowExtras,
  'inactiveWorkspaceNow' | 'activeWorktreeId' | 'worktreeIdsWithUnfinishedAgent'
>

/** What the feed's "Hide inactive" reads beyond its rows. */
export function useInactiveFeedExtras(
  state: HostScreenState,
  now: number,
  lastVisited: LastVisitedWorktreeOnHost | null,
  rows: readonly Worktree[]
): InactiveFeedExtras {
  const hideInactive = state.view.filters.hideInactiveWorkspaces
  // A search still finds a workspace "Hide inactive" leaves out of the list.
  const searching = state.search.trim() !== ''
  const activeWorktreeId = lastVisited?.worktreeId ?? null
  const unfinished = useMemo(
    () =>
      hideInactive
        ? new Set(rows.filter(hasUnfinishedAgent).map((row) => row.worktreeId))
        : undefined,
    [hideInactive, rows]
  )
  return useMemo(
    () => ({
      inactiveWorkspaceNow: searching ? undefined : now,
      activeWorktreeId,
      worktreeIdsWithUnfinishedAgent: unfinished
    }),
    [searching, now, activeWorktreeId, unfinished]
  )
}
