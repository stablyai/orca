import type { AppState } from '@/store/types'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import type { WorkspaceStatusDefinition, Worktree } from '../../../../../../shared/worktree/types'
import { getHostSectionCollapseKey } from '../../../../../../shared/sidebar-list/hosts/host-section-collapse'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { getWorktreeLineageGroupKey } from '../../../../../../shared/sidebar-list/sections/group-keys'
import type { ProjectGroupingModel } from '../../../../../../shared/sidebar-list/sections/project-section-grouping'
import type { WorktreeOccurrencePlan } from '../../../../../../shared/sidebar-list/lineage/worktree-occurrence-plan'
import {
  getSectionGroupBy,
  type PinnedWorktreeDisplayPolicy,
  type WorktreeGroupBy
} from '../../../../../../shared/sidebar-list/row-types'
import { planSidebarRows } from '../../../../../../shared/sidebar-list/sidebar-row-plan'
import type { SidebarLineageParentIdentities } from '../../../../../../shared/sidebar-list/lineage/worktree-lineage-projection'
import { createSidebarPRGroupReader } from '../grouping/pr-group-key'

export function getWorktreeRevealCollapsedGroupKeys(args: {
  occurrencePlan?: WorktreeOccurrencePlan<Worktree>
  worktree: Worktree
  worktrees: readonly Worktree[]
  visibleWorktrees?: readonly Worktree[]
  filterRepoIds?: readonly string[]
  worktreeLineageById: Readonly<Record<string, WorktreeLineage>>
  /** Needed only without an occurrence plan, so a parent on another machine is revealed too. */
  lineageParentIdentities?: SidebarLineageParentIdentities
  repoMap: Map<string, Repo>
  defaultHostId: ExecutionHostId
  hostScopedGroups: boolean
  collapsedGroups: ReadonlySet<string>
  groupBy: WorktreeGroupBy
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
  prCache: AppState['prCache'] | null
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  projectGroups: readonly ProjectGroup[]
  projectGrouping?: ProjectGroupingModel
}): string[] {
  const hostId = getWorktreeExecutionHostId(
    args.worktree,
    args.repoMap.get(args.worktree.repoId),
    args.defaultHostId
  )
  const plan =
    args.occurrencePlan ??
    planSidebarRows({
      groupBy: getSectionGroupBy(args.groupBy),
      sortBy: 'smart',
      worktrees: [...(args.visibleWorktrees ?? args.worktrees)],
      repoMap: args.repoMap,
      prGroupOf: createSidebarPRGroupReader(args.repoMap, args.prCache),
      workspaceStatuses: args.workspaceStatuses,
      projectOrderBy: 'manual',
      lineageById: { ...args.worktreeLineageById },
      lineageParentIdentities: args.lineageParentIdentities,
      worktreeMap: new Map(args.worktrees.map((row) => [row.id, row])),
      nestLineage: true,
      projectGroups: args.projectGroups,
      placeholderRepoIds: new Set(),
      importedWorktreesByRepo: new Map(),
      newExternalWorktreesInboxByRepo: new Map(),
      pendingCreations: [],
      projectGrouping: args.projectGrouping,
      folderWorkspaces: [],
      defaultHostId: args.defaultHostId,
      pinnedDisplayPolicy: args.pinnedDisplayPolicy,
      filterRepoIds: args.filterRepoIds ?? []
    }).occurrencePlan
  const occurrence = plan.preferredByIdentity.get(getWorktreeHostIdentity(args.worktree))
  if (!occurrence) {
    return []
  }
  const keys: string[] = []
  let root = args.worktree
  let ancestor = occurrence.parent
  while (ancestor) {
    keys.push(getWorktreeLineageGroupKey(ancestor.row))
    root = ancestor.row
    ancestor = ancestor.parent
  }
  // Only Group by Host draws host sections; a nested row sits in its lineage root's.
  if (args.groupBy === 'host') {
    keys.push(
      `host:${getWorktreeExecutionHostId(root, args.repoMap.get(root.repoId), args.defaultHostId)}`
    )
  }
  let path: typeof occurrence.sectionPath | undefined = occurrence.sectionPath
  while (path) {
    keys.push(args.hostScopedGroups ? getHostSectionCollapseKey(path.key, hostId) : path.key)
    path = path.parent
  }
  return [...new Set(keys)].filter((key) => args.collapsedGroups.has(key))
}
