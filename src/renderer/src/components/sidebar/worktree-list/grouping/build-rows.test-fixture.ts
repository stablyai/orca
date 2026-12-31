import type { AppState } from '@/store/types'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { ProjectOrderBy } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import type { WorkspaceStatusDefinition, Worktree } from '../../../../../../shared/worktree/types'
import { cloneDefaultWorkspaceStatuses } from '../../../../../../shared/workspace/status/workspace-statuses'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { ProjectGroupingModel } from '../../../../../../shared/sidebar-list/sections/project-section-grouping'
import {
  getPinnedWorktreeDisplayPolicy,
  type ImportedWorktreesCardCandidate,
  type NewExternalWorktreesInboxCandidate,
  type PendingCreationRef,
  type PinnedWorktreeDisplayPolicy,
  type Row,
  type WorktreeGroupBy
} from '../../../../../../shared/sidebar-list/row-types'

import { planSidebarRows } from '../../../../../../shared/sidebar-list/sidebar-row-plan'
import type { TagSectionOrder } from '../../../../../../shared/sidebar-list/sections/tag-section-order'
import type { PRCacheView } from '../../../../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import { createSidebarPRGroupReader } from './pr-group-key'

/** Test-only positional entry to the shared row builder, with the window's defaults. */
export function buildSidebarRowPlan(
  groupBy: WorktreeGroupBy,
  worktrees: Worktree[],
  repoMap: Map<string, Repo>,
  prCache: PRCacheView | null,
  _collapsedGroups: Set<string>,
  repoOrder?: Map<string, number>,
  workspaceStatuses: readonly WorkspaceStatusDefinition[] = cloneDefaultWorkspaceStatuses(),
  projectOrderBy: ProjectOrderBy = 'manual',
  lineageById: Record<string, WorktreeLineage> = {},
  worktreeMap = new Map<string, Worktree>(worktrees.map((worktree) => [worktree.id, worktree])),
  nestLineage = false,
  settings?: AppState['settings'],
  projectGroups: readonly ProjectGroup[] = [],
  placeholderRepos: ReadonlyMap<string, Repo> = new Map(),
  importedWorktreesByRepo: ReadonlyMap<string, ImportedWorktreesCardCandidate> = new Map(),
  newExternalWorktreesInboxByRepo: ReadonlyMap<
    string,
    NewExternalWorktreesInboxCandidate
  > = new Map(),
  pendingCreations: readonly PendingCreationRef[] = [],
  projectGrouping?: ProjectGroupingModel,
  folderWorkspaces: readonly FolderWorkspace[] = [],
  hostLabelById?: ReadonlyMap<string, string>,
  defaultHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID,
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy = getPinnedWorktreeDisplayPolicy(settings),
  filterRepoIds: readonly string[] = [],
  tagOrder?: TagSectionOrder
) {
  return planSidebarRows({
    groupBy,
    sortBy: 'smart',
    worktrees,
    repoMap,
    repos: [...repoMap.values()],
    prGroupOf: createSidebarPRGroupReader(repoMap, prCache),
    repoOrder,
    workspaceStatuses,
    projectOrderBy,
    lineageById,
    worktreeMap,
    nestLineage,
    projectGroups,
    placeholderRepos,
    importedWorktreesByRepo,
    newExternalWorktreesInboxByRepo,
    pendingCreations,
    projectGrouping,
    folderWorkspaces,
    hostLabelById,
    defaultHostId,
    pinnedDisplayPolicy,
    filterRepoIds,
    tagOrder
  })
}

export function buildRows(...args: Parameters<typeof buildSidebarRowPlan>): Row[] {
  return buildSidebarRowPlan(...args).render(args[4])
}
