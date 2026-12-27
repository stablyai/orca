import { useEffect, useMemo } from 'react'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeGroupBy } from '#shared/sidebar-list/row-types'
import type { SidebarProjectStatusFilter } from '#shared/sidebar-list/sidebar-feed-extras'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo,
  type ProjectGroupingModel
} from '#shared/sidebar-list/sections/project-section-grouping'
import { getWorkspaceStatus } from '#shared/workspace/status/workspace-statuses'
import type { WorkspaceStatusDefinition, Worktree } from '#shared/worktree/types'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { useContextWorkspaceStatuses } from '../../workspace-status/presentation/use-workspace-board-statuses'
import {
  forgetRemovedStatuses,
  readProjectStatusPreferences,
  useProjectStatusPreferences
} from './project-status-preferences'

export function createProjectStatusFilter(
  repoMap: ReadonlyMap<string, Repo>,
  grouping: ProjectGroupingModel,
  groupBy: WorktreeGroupBy,
  statusesForWorktree: (worktree: Worktree) => readonly WorkspaceStatusDefinition[],
  preferences = readProjectStatusPreferences()
): SidebarProjectStatusFilter | undefined {
  // Only project headers offer the controls to restore hidden rows.
  if (groupBy !== 'repo' || !preferences.size) {
    return undefined
  }
  const index = buildProjectGroupingIndex(grouping)
  const hidden = new Map<string, ReadonlySet<string>>()
  for (const id of repoMap.keys()) {
    const ids = preferences.get(getProjectGroupingForRepo(id, repoMap, index).key)
    if (ids?.size) {
      hidden.set(id, ids)
    }
  }
  return hidden.size
    ? (worktree) =>
        !hidden
          .get(worktree.repoId)
          ?.has(getWorkspaceStatus(worktree, statusesForWorktree(worktree)))
    : undefined
}

function readStatusCatalogs() {
  const { workspaceStatuses, hostWorkspaceStatuses } = useAppStore.getState()
  return { workspaceStatuses, hostWorkspaceStatuses }
}

export function useProjectStatusFilter(
  repoMap: ReadonlyMap<string, Repo>,
  grouping: ProjectGroupingModel,
  groupBy: WorktreeGroupBy
) {
  const preferences = useProjectStatusPreferences()
  const { statusesForWorktree } = useContextWorkspaceStatuses([])
  const hasPreferences = preferences.size > 0
  useEffect(() => {
    if (!hasPreferences) {
      return
    }
    // Observe cache clears even if React batches the replacement catalog into the same render.
    let previous = readStatusCatalogs()
    return subscribeAppStoreKeys(['workspaceStatuses', 'hostWorkspaceStatuses'], () => {
      const current = readStatusCatalogs()
      forgetRemovedStatuses(previous, current)
      previous = current
    })
  }, [hasPreferences])
  return useMemo(
    () => createProjectStatusFilter(repoMap, grouping, groupBy, statusesForWorktree, preferences),
    [repoMap, grouping, groupBy, statusesForWorktree, preferences]
  )
}
