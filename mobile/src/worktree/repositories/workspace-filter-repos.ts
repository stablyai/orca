import { getRepoExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { resolveRepoBadgeColor } from '../../../../src/shared/repository/appearance/repo-badge-color'
import { buildSectionRepoMap } from '../workspace-list/section-repo-map'
import type { SectionRepo, Worktree } from '../workspace-list/workspace-list-types'
import type { Translate } from '../../i18n/mobile-i18n'
import { isRepoHidden } from '../../../../src/shared/project/catalog/hidden-projects'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo,
  type ProjectSectionModel
} from '../../../../src/shared/sidebar-list/sections/project-section-grouping'

export type WorkspaceSectionRepo = {
  /** Unique per sidebar project: its host copies select together. */
  key: string
  name: string
  /** The row's first repo id; every host copy is in repoIds. */
  id: string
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
  const projectIndex = buildProjectGroupingIndex(grouping)
  const repoMap = new Map(visible.map((repo) => [repo.id, repo]))
  const byKey = new Map<string, WorkspaceSectionRepo>()
  for (const repo of visible) {
    const groupingForRepo = getProjectGroupingForRepo(repo.id, repoMap, projectIndex)
    const entry = byKey.get(groupingForRepo.key)
    if (entry) {
      entry.repoIds.push(repo.id)
      continue
    }
    byKey.set(groupingForRepo.key, {
      key: groupingForRepo.key,
      name: groupingForRepo.label,
      id: repo.id,
      repoIds: [repo.id],
      color: sectionRepoColor(repo)
    })
  }
  return [...byKey.values()]
}
