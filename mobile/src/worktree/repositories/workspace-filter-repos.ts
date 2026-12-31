import { getRepoExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { resolveRepoBadgeColor } from '../../../../src/shared/repository/appearance/repo-badge-color'
import { buildSectionRepoMap } from '../workspace-list/section-repo-map'
import type { SectionRepo, Worktree } from '../workspace-list/workspace-list-types'
import type { Translate } from '../../i18n/mobile-i18n'
import { isRepoHidden } from '../../../../src/shared/project/catalog/hidden-projects'
import { buildProjectFilterEntries } from '../../../../src/shared/sidebar-list/sections/project-filter-entries'
import {
  buildProjectGroupingIndex,
  type ProjectSectionModel
} from '../../../../src/shared/sidebar-list/sections/project-section-grouping'

export type WorkspaceSectionRepo = {
  /** Unique per sidebar project: its host copies select together. */
  key: string
  name: string
  /** Every host copy's own name, for search. */
  names: string[]
  repoIds: string[]
  color: string
}

export function sectionRepoColor(repo: Pick<SectionRepo, 'badgeColor'>): string {
  return resolveRepoBadgeColor(repo.badgeColor)
}

// List catalog repos per project, as the desktop sidebar does; before catalogs arrive, derive candidates from workspace rows.
export function buildFilterRepos(
  filterCatalogRepos: readonly SectionRepo[],
  worktrees: readonly Worktree[],
  t: Translate,
  grouping?: ProjectSectionModel
): WorkspaceSectionRepo[] {
  const repos =
    filterCatalogRepos.length > 0
      ? filterCatalogRepos
      : [...buildSectionRepoMap([], worktrees, t).values()]
  const seen = new Set<string>()
  const visible = repos.filter((repo) => {
    const key = `${getRepoExecutionHostId(repo)}|${repo.id}`
    if (seen.has(key) || isRepoHidden(repo)) {
      return false
    }
    seen.add(key)
    return true
  })
  return buildProjectFilterEntries(visible, buildProjectGroupingIndex(grouping)).map((entry) => ({
    key: entry.key,
    name: entry.label,
    names: entry.names,
    repoIds: entry.repoIds,
    color: sectionRepoColor(entry.repo)
  }))
}
