import { createContext, useEffect, useMemo, useState } from 'react'
import type { ProjectWindowScope } from '#shared/sidebar-list/project-window-scope'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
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
  createStatusCatalogObserver,
  readProjectStatusPreferences,
  useProjectStatusPreferences
} from './project-status-preferences'

export const ProjectStatusFilteringEnabled = createContext(true)

export function supportsProjectStatusFilter(scope?: ProjectWindowScope): boolean {
  return !scope || scope.kind === 'project'
}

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

export function useProjectStatusFilter(
  repoMap: ReadonlyMap<string, Repo>,
  grouping: ProjectGroupingModel,
  groupBy: WorktreeGroupBy,
  currentWorktreeId: string | null,
  currentHostId: ExecutionHostId | null
) {
  const preferences = useProjectStatusPreferences()
  const { statusesForWorktree } = useContextWorkspaceStatuses([])
  const hasPreferences = preferences.size > 0
  useEffect(() => {
    if (!hasPreferences) {
      return
    }
    // Observe cache clears even if React batches the replacement catalog into the same render.
    const observe = createStatusCatalogObserver(useAppStore.getState())
    return subscribeAppStoreKeys(['committedWorkspaceStatuses', 'hostWorkspaceStatuses'], () => {
      observe(useAppStore.getState())
    })
  }, [hasPreferences])
  const filter = useMemo(
    () => createProjectStatusFilter(repoMap, grouping, groupBy, statusesForWorktree, preferences),
    [repoMap, grouping, groupBy, statusesForWorktree, preferences]
  )
  const scope = useMemo(
    () => ({ currentWorktreeId, currentHostId, groupBy, preferences }),
    [currentWorktreeId, currentHostId, groupBy, preferences]
  )
  const [reveal, setReveal] = useState<{ scope: typeof scope; target: Worktree } | null>(null)
  const revealed = reveal?.scope === scope ? reveal.target : null
  const projectStatusFilter = useMemo(() => {
    if (!filter || !revealed) {
      return filter
    }
    const identity = getWorktreeHostIdentity(revealed)
    return (row: Worktree) =>
      (row.workspaceStatus === revealed.workspaceStatus &&
        getWorktreeHostIdentity(row) === identity) ||
      filter(row)
  }, [filter, revealed])
  return {
    projectStatusFilter,
    revealProjectStatus: (target: Worktree) => setReveal({ scope, target })
  }
}
