import { useMemo } from 'react'
import { renderSidebarFeedRows } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-rows'
import { hasHostScopedGroups } from '../../../../../../shared/sidebar-list/hosts/host-section-collapse'
import { getWorktreeRevealCollapsedGroupKeys } from '../navigation/worktree-reveal-group-keys'
import type { AppState } from '@/store/types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorkspaceStatusDefinition, Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import type {
  PinnedWorktreeDisplayPolicy,
  WorktreeGroupBy
} from '../../../../../../shared/sidebar-list/row-types'
import type { ProjectGroupingModel } from '../../../../../../shared/sidebar-list/sections/project-section-grouping'
import { getFolderWorkspaceRevealGroupKeys } from '../navigation/folder-reveal'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

// While the agent send picker targets a workspace, force open every section that hides it.
export function useEffectiveCollapsedGroups(args: {
  planned: Parameters<typeof renderSidebarFeedRows>[0]
  view: Parameters<typeof renderSidebarFeedRows>[1]
  collapsedGroups: Set<string>
  agentSendTargetWorktreeId: string | null
  groupBy: WorktreeGroupBy
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
  worktrees: readonly Worktree[]
  visibleWorktrees: readonly Worktree[]
  filterRepoIds?: readonly string[]
  repoMap: Map<string, Repo>
  worktreeMap: Map<string, Worktree>
  worktreeLineageById: Record<string, WorktreeLineage>
  prCache: AppState['prCache'] | null
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  projectGroups: readonly ProjectGroup[]
  projectGrouping: ProjectGroupingModel
  folderWorkspaces: readonly FolderWorkspace[]
  defaultHostId: ExecutionHostId
}): Set<string> {
  const {
    collapsedGroups,
    planned,
    view,
    agentSendTargetWorktreeId,
    groupBy,
    pinnedDisplayPolicy,
    worktrees,
    visibleWorktrees,
    filterRepoIds,
    repoMap,
    worktreeMap,
    worktreeLineageById,
    prCache,
    workspaceStatuses,
    projectGroups,
    projectGrouping,
    folderWorkspaces,
    defaultHostId
  } = args
  const unifiedSidebar = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalUnifiedSidebar === true
  )
  return useMemo(() => {
    if (!agentSendTargetWorktreeId) {
      return collapsedGroups
    }
    const hostScopedGroups = view.groupProjectsByHost
      ? hasHostScopedGroups(renderSidebarFeedRows(planned, view, collapsedGroups).sectionRows)
      : planned.hostScoped
    const targetWorktree = worktreeMap.get(agentSendTargetWorktreeId)
    if (!targetWorktree) {
      // Folder workspaces are absent from worktreeMap but still need picker-driven section reveal.
      const folderKeys = getFolderWorkspaceRevealGroupKeys(
        agentSendTargetWorktreeId,
        folderWorkspaces,
        projectGroups,
        {
          groupBy,
          pinnedDisplayPolicy,
          workspaceStatuses,
          defaultHostId,
          hostScopedGroups,
          unifiedSidebar
        }
      )
      if (folderKeys.length === 0) {
        return collapsedGroups
      }
      const nextForFolder = new Set(collapsedGroups)
      for (const groupKey of folderKeys) {
        nextForFolder.delete(groupKey)
      }
      return nextForFolder
    }
    const next = new Set(collapsedGroups)
    for (const groupKey of getWorktreeRevealCollapsedGroupKeys({
      occurrencePlan: planned.plan.occurrencePlan,
      worktree: targetWorktree,
      worktrees,
      visibleWorktrees,
      filterRepoIds,
      worktreeLineageById,
      repoMap,
      defaultHostId,
      hostScopedGroups,
      collapsedGroups,
      groupBy,
      pinnedDisplayPolicy,
      prCache,
      workspaceStatuses,
      projectGroups,
      projectGrouping
    })) {
      next.delete(groupKey)
    }
    return next
  }, [
    agentSendTargetWorktreeId,
    collapsedGroups,
    planned,
    view,
    groupBy,
    pinnedDisplayPolicy,
    worktrees,
    visibleWorktrees,
    filterRepoIds,
    prCache,
    projectGroups,
    projectGrouping,
    repoMap,
    workspaceStatuses,
    worktreeLineageById,
    worktreeMap,
    folderWorkspaces,
    defaultHostId,
    unifiedSidebar
  ])
}
