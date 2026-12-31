import { getRepoExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { resolveRepoBadgeColor } from '../../../../src/shared/repository/appearance/repo-badge-color'
import { buildSectionRepoMap } from '../workspace-list/section-repo-map'
import type { SectionRepo, Worktree } from '../workspace-list/workspace-list-types'
import type { Translate } from '../../i18n/mobile-i18n'
import {
  getRepoDisplayLabelKey,
  getRepoDisplayLabelsByPath
} from '../../../../src/shared/repository/appearance/repo-display-labels'
import { isRepoHiddenFromProjects } from '../../../../src/shared/project/catalog/hidden-projects'
import type { ProjectSectionModel } from '#shared/sidebar-list/sections/project-section-grouping'
import { groupProjectFilterRepos } from '#shared/sidebar-list/sections/project-filter-selection'
import {
  summarizeActiveWorkspaceFilters,
  type WorkspaceRowFilters
} from '#shared/workspace-view/workspace-row-filters'

export type WorkspaceSectionRepo = {
  key: string
  name: string
  lowerSearchText: string
  repoIds: readonly string[]
  color: string
}

export function sectionRepoColor(repo: Pick<SectionRepo, 'badgeColor'>): string {
  return resolveRepoBadgeColor(repo.badgeColor)
}

// List catalog repos per host; before catalogs arrive, derive candidates from workspace rows.
export function buildFilterRepos(
  filterCatalogRepos: readonly SectionRepo[],
  worktrees: readonly Worktree[],
  t: Translate,
  grouping: ProjectSectionModel | null
): WorkspaceSectionRepo[] {
  const repos =
    filterCatalogRepos.length > 0
      ? filterCatalogRepos
      : [...buildSectionRepoMap([], worktrees, t).values()]
  const { groups } = groupProjectFilterRepos(
    repos.filter((repo) => !isRepoHiddenFromProjects(repo)),
    grouping,
    (repo) => `${getRepoExecutionHostId(repo)}|${repo.id}`
  )
  const labels = getRepoDisplayLabelsByPath([...groups.values()].map(({ repo }) => repo))
  return [...groups].map(([key, { repo, checkouts, repoIds }]) => {
    const name = labels.get(getRepoDisplayLabelKey(repo)) ?? repo.displayName
    const terms = checkouts.flatMap((member) => [member.displayName, member.path])
    return {
      key,
      name,
      lowerSearchText: [name, ...terms].join('\n').toLowerCase(),
      color: sectionRepoColor(repo),
      repoIds
    }
  })
}

export function summarizeMobileWorkspaceFilters(
  filters: WorkspaceRowFilters,
  repos: readonly WorkspaceSectionRepo[],
  isHidden: (id: string) => boolean
) {
  const selected = new Set(filters.filterRepoIds)
  // Count a partial selection once even when its first checkout is not selected.
  const ids = repos.map(({ repoIds }) => repoIds.find((id) => selected.has(id)) ?? repoIds[0])
  return summarizeActiveWorkspaceFilters(filters, ids, isHidden)
}
