import { preferConfirmedPlaceholders } from '../../../../src/shared/sidebar-list/catalog/empty-project-placeholder-repos'
import { getRepoExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { isRepoHidden } from '../../../../src/shared/project/catalog/hidden-projects'
import type { ProjectGroupSearchScope } from '../workspace-list/workspace-list-search'
import type { ProjectSectionCatalog } from './project-section-catalog'
import type { SectionRepo, Worktree } from '../workspace-list/workspace-list-types'

/** Drops catalog projects whose rows only another section (Bots) lists, so a project with rows is
 *  never drawn as an empty placeholder. */
export function withoutProjectsListedElsewhere(
  catalog: ProjectSectionCatalog,
  shown: readonly Worktree[],
  allHostRows: readonly Worktree[] | undefined
): ProjectSectionCatalog {
  if (shown === allHostRows) {
    return catalog
  }
  const shownRepoIds = new Set(shown.map((w) => w.repoId))
  const elsewhere = new Set(
    (allHostRows ?? []).map((w) => w.repoId).filter((repoId) => !shownRepoIds.has(repoId))
  )
  return elsewhere.size === 0
    ? catalog
    : { ...catalog, repos: catalog.repos.filter((repo) => !elsewhere.has(repo.id)) }
}

export function projectPlaceholderIds(args: {
  catalog: ProjectSectionCatalog
  worktrees: readonly Worktree[]
  listedFilterIds: readonly string[]
  search: ProjectGroupSearchScope | null
  isSearchPlaceholderHidden?: (repo: SectionRepo) => boolean
  allowUnconfirmed?: boolean
  shownRows: readonly Worktree[]
  shownRepoIdOf: (row: Worktree) => string
  projectKeyOf: (repoId: string) => string
  repoMap: Map<string, SectionRepo>
}): string[] {
  const { catalog, listedFilterIds, search, isSearchPlaceholderHidden } = args
  const represented = new Set(args.worktrees.map((w) => w.repoId))
  const placeholders = withoutUnlistedHostPlaceholders(
    catalog.repos.filter(
      (repo) =>
        !represented.has(repo.id) &&
        !isRepoHidden(repo) &&
        (args.allowUnconfirmed || !isSearchPlaceholderHidden?.(repo)) &&
        (listedFilterIds.length === 0 || listedFilterIds.includes(repo.id)) &&
        (!search ||
          search.matchesRepoName(repo) ||
          (repo.projectGroupId != null && search.matchedGroupIds.has(repo.projectGroupId)))
    ),
    args.shownRows,
    args.shownRepoIdOf,
    catalog.unlistedHostIds,
    args.projectKeyOf
  )
  // Grouping reads by id alone. Keep the matching host's copy for each empty search result.
  if (isSearchPlaceholderHidden) {
    const preferred = args.allowUnconfirmed ? new Set<string>() : null
    for (const repo of placeholders) {
      if (preferred) {
        if (!isSearchPlaceholderHidden(repo)) {
          preferred.add(repo.id)
        } else if (preferred.has(repo.id)) {
          continue
        }
      }
      args.repoMap.set(repo.id, repo)
    }
    if (preferred?.size && preferred.size < placeholders.length) {
      const ids = new Set(placeholders.map((repo) => repo.id))
      preferConfirmedPlaceholders(ids, (id) => !preferred.has(id), args.projectKeyOf)
      return [...ids]
    }
  }
  return placeholders.map((repo) => repo.id)
}

/** An unlisted server's rows list under the phone's own pairing, so its repo may join a project
 *  section that a shown row or a listed host's empty section opens, but never opens one itself. The
 *  catalog stays whole, so a shared project keeps its order and header copy. */
export function withoutUnlistedHostPlaceholders(
  placeholders: readonly SectionRepo[],
  shownRows: readonly Worktree[],
  shownRepoIdOf: (row: Worktree) => string,
  unlistedHostIds: readonly string[] | undefined,
  projectKeyOf: (repoId: string) => string
): readonly SectionRepo[] {
  const unlisted = new Set(unlistedHostIds)
  if (unlisted.size === 0) {
    return placeholders
  }
  const isUnlisted = (repo: SectionRepo) => unlisted.has(getRepoExecutionHostId(repo))
  const openKeys = new Set(shownRows.map((row) => projectKeyOf(shownRepoIdOf(row))))
  for (const repo of placeholders) {
    if (!isUnlisted(repo)) {
      openKeys.add(projectKeyOf(repo.id))
    }
  }
  return placeholders.filter((repo) => !isUnlisted(repo) || openKeys.has(projectKeyOf(repo.id)))
}
