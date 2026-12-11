import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { ProjectGroupingModel } from '../../../../../../shared/sidebar-list/sections/project-section-grouping'
import { isRepoHiddenFromProjects } from '../../../../../../shared/project/catalog/hidden-projects'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getRepoIdsFromHeaderRowKey } from './reveal-ancestors'

/** The workspace whose filters must widen for a filter-hidden project header to render.
 *  Null when a project workspace already passes the filters (only collapsed ancestors hide it)
 *  or when the header names no project with a revealable workspace. */
export function getFilterHiddenProjectRevealWorkspace(args: {
  rowKey: string
  repoMap: Map<string, Repo>
  projectGrouping: ProjectGroupingModel
  visibleWorktrees: readonly Worktree[]
  worktrees: readonly Worktree[]
}): Worktree | null {
  const repoIds = getRepoIdsFromHeaderRowKey(args.rowKey, args.repoMap, args.projectGrouping)
  if (
    repoIds.length === 0 ||
    args.visibleWorktrees.some((worktree) => repoIds.includes(worktree.repoId))
  ) {
    return null
  }
  return (
    args.worktrees.find(
      (candidate) =>
        !candidate.isArchived &&
        repoIds.includes(candidate.repoId) &&
        !isRepoHiddenFromProjects(args.repoMap.get(candidate.repoId))
    ) ?? null
  )
}
