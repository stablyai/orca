import {
  getProjectGroupHeaderKey,
  isProjectSectionGroupKey
} from '../../../../../../shared/sidebar-list/sections/group-keys'
import type { SidebarOccurrenceSection } from '../../../../../../shared/sidebar-list/sections/sidebar-row-plan-sections'
import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { ProjectGroupingModel } from '../../../../../../shared/sidebar-list/sections/project-section-grouping'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { ProjectOrderBy } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import type {
  ImportedWorktreesCardCandidate,
  NewExternalWorktreesInboxCandidate,
  PinnedWorktreeDisplayPolicy,
  WorktreeGroupBy
} from '../../../../../../shared/sidebar-list/row-types'
import type { WorkspaceSortBy as SortBy } from '../../../../../../shared/workspace-view/workspace-row-sort'
import type { WorkspaceStatusDefinition, Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import type { ProjectWindowScope } from '../../../../../../shared/sidebar-list/project-window-scope'
import type { SidebarWorktreeFilters } from './use-filters'
import type { useSidebarExternalWorktreeCards } from './use-external-worktree-cards'
import type { useSidebarHostVisibleScope } from './use-host-visible-scope'
import type { useSidebarSectionRows } from './use-section-rows'

export type SidebarListModelArgs = {
  filterState: SidebarWorktreeFilters['filterState']
  sortBy: SortBy
  groupBy: WorktreeGroupBy
  projectOrderBy: ProjectOrderBy
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
  defaultHostId: ExecutionHostId
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  settings: AppState['settings']
  collapsedGroups: Set<string>
  repos: readonly Repo[]
  repoMap: Map<string, Repo>
  allWorktrees: readonly Worktree[]
  worktreeMap: Map<string, Worktree>
  worktreeLineageById: Record<string, WorktreeLineage>
  projectGroups: readonly ProjectGroup[]
  folderWorkspaces: readonly FolderWorkspace[]
  projectGrouping: ProjectGroupingModel
  detectedWorktreesByRepo: AppState['detectedWorktreesByRepo']
  prCache: AppState['prCache'] | null
  agentSendTargetWorktreeId: string | null
  projectWindowScope?: ProjectWindowScope
}

export type SidebarListModel = {
  visibleWorktrees: Worktree[]
  visibleScope: ReturnType<typeof useSidebarHostVisibleScope>
  externalWorktreeCards: ReturnType<typeof useSidebarExternalWorktreeCards>
  rowModel: ReturnType<typeof useSidebarSectionRows>
}

export type SectionRowsArgs = {
  hostGroupCatalog: readonly ProjectGroup[]
  agentSendTargetWorktreeId?: string | null
  groupBy: WorktreeGroupBy
  sortBy: SortBy
  projectOrderBy: ProjectOrderBy
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
  defaultHostId: ExecutionHostId
  worktrees: Worktree[]
  repos: readonly Repo[]
  repoMap: Map<string, Repo>
  worktreeMap: Map<string, Worktree>
  worktreeLineageById: Record<string, WorktreeLineage>
  prCache: AppState['prCache'] | null
  settings: AppState['settings']
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  effectiveCollapsedGroups: Set<string>
  projectGrouping: ProjectGroupingModel
  visibleReposForRows: readonly Repo[]
  visibleProjectGroupsForRows: readonly ProjectGroup[]
  visibleFolderWorkspacesForRows: readonly FolderWorkspace[]
  importedWorktreesByRepo: ReadonlyMap<string, ImportedWorktreesCardCandidate>
  newExternalWorktreesInboxByRepo: ReadonlyMap<string, NewExternalWorktreesInboxCandidate>
  filterRepoIds: readonly string[]
  visibleWorkspaceHostIds: readonly ExecutionHostId[] | null
  workspaceHostScope: AppState['workspaceHostScope']
  ignoreHiddenProjects?: boolean
}

export function getVisibleProjectSections(
  sections: readonly SidebarOccurrenceSection[],
  projectGroups: readonly ProjectGroup[]
) {
  const visibleProjectRepoIdsBySection = new Map<string, ReadonlySet<string>>()
  for (const { key, group } of sections) {
    visibleProjectRepoIdsBySection.set(group.hostPlacement?.projectKey ?? key, group.repoIds)
  }
  const projectSectionCount = new Set([
    ...[...visibleProjectRepoIdsBySection.keys()].filter(isProjectSectionGroupKey),
    ...projectGroups.map(({ id }) => getProjectGroupHeaderKey(id))
  ]).size
  return { visibleProjectRepoIdsBySection, projectSectionCount }
}
