import { isRepoHidden } from '../../../../src/shared/project/catalog/hidden-projects'
import { rowMatchesProjectGroupFilter } from '../../../../src/shared/workspace-view/project-group-filter'
import type { SectionRepo } from './workspace-list-types'

/** Empty-project placeholders that still pass the list's project, group, and search filters. */
export function placeholderReposForWorkspaceList(args: {
  repos: readonly SectionRepo[]
  representedRepoIds: ReadonlySet<string>
  listedFilterIds: readonly string[]
  filterProjectGroupIds: readonly string[]
  matchesRepoName: (repo: SectionRepo) => boolean
  matchedGroupIds: ReadonlySet<string>
  query: string
}): SectionRepo[] {
  const q = args.query
  return args.repos.filter(
    (repo) =>
      !args.representedRepoIds.has(repo.id) &&
      !isRepoHidden(repo) &&
      (args.listedFilterIds.length === 0 || args.listedFilterIds.includes(repo.id)) &&
      rowMatchesProjectGroupFilter(repo.projectGroupId, args.filterProjectGroupIds) &&
      (!q ||
        args.matchesRepoName(repo) ||
        (repo.projectGroupId != null && args.matchedGroupIds.has(repo.projectGroupId)))
  )
}
