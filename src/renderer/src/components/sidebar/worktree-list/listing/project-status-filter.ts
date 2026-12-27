import { useEffect, useMemo, useRef } from 'react'
import type { Repo } from '#shared/repository/repo-types'
import type { SidebarProjectStatusFilter } from '#shared/sidebar-list/sidebar-feed-extras'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo,
  type ProjectGroupingModel
} from '#shared/sidebar-list/sections/project-section-grouping'
import { getWorkspaceStatus } from '#shared/workspace/status/workspace-statuses'
import type { WorkspaceStatusDefinition, Worktree } from '#shared/worktree/types'
import {
  useAllOfferedWorkspaceStatuses,
  useContextWorkspaceStatuses
} from '../../workspace-status/presentation/use-workspace-board-statuses'
import {
  forgetRemovedStatuses,
  readProjectStatusPreferences,
  useProjectStatusPreferences
} from './project-status-preferences'

export function createProjectStatusFilter(
  repoMap: ReadonlyMap<string, Repo>,
  grouping: ProjectGroupingModel,
  statusesForWorktree: (worktree: Worktree) => readonly WorkspaceStatusDefinition[],
  preferences = readProjectStatusPreferences()
): SidebarProjectStatusFilter | undefined {
  if (!preferences.size) {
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
    ? {
        repoIds: new Set(hidden.keys()),
        accepts: (worktree) =>
          !hidden
            .get(worktree.repoId)
            ?.has(getWorkspaceStatus(worktree, statusesForWorktree(worktree)))
      }
    : undefined
}

export function useProjectStatusFilter(
  repoMap: ReadonlyMap<string, Repo>,
  grouping: ProjectGroupingModel
) {
  const preferences = useProjectStatusPreferences()
  const { statusesForWorktree } = useContextWorkspaceStatuses([])
  const statuses = useAllOfferedWorkspaceStatuses()
  const previous = useRef(statuses)
  useEffect(() => {
    // Only forget observed removals. A paired host's catalog may still be loading at startup.
    if (preferences.size && previous.current !== statuses) {
      const removed = new Set(previous.current.map((status) => status.id))
      for (const status of statuses) {
        removed.delete(status.id)
      }
      if (removed.size) {
        forgetRemovedStatuses(removed)
      }
    }
    previous.current = statuses
  }, [statuses, preferences])
  return useMemo(
    () => createProjectStatusFilter(repoMap, grouping, statusesForWorktree, preferences),
    [repoMap, grouping, statusesForWorktree, preferences]
  )
}
