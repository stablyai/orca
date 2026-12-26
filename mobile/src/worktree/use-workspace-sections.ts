import { useCallback, useMemo } from 'react'
import { withoutProjectsListedElsewhere } from './project-sections/projects-listed-elsewhere'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { WorkspaceStatusDefinition } from '../../../src/shared/worktree/types'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import {
  getRepoHostIdentityForParts,
  type HostScopedRepoKey
} from '../../../src/shared/repository/repo-host-identity'
import type { HostRepoCatalogRow } from '../host-screen/host-screen-reply-schema'
import type {
  WorkspaceGroupBy,
  WorkspaceSortBy
} from '../../../src/shared/workspace-view/workspace-view-options'
import type { ProjectSectionCatalog } from './project-sections/project-section-catalog'
import { buildMobileWorkspacePlan } from './workspace-list/workspace-list-sections'
import { buildSectionRepoMap } from './workspace-list/section-repo-map'
import type {
  FilterState,
  Section,
  SectionRepo,
  Worktree
} from './workspace-list/workspace-list-types'
import { buildFilterRepos, type WorkspaceSectionRepo } from './repositories/workspace-filter-repos'
import type { WorktreeHostContextOf } from './row-presentation/worktree-host-context-labels'
import type { MobileLineageStores } from './agent-lineage/mobile-workspace-lineage'

export function indexSearchHiddenAt(repos: readonly HostRepoCatalogRow[]) {
  const hidden = new Map<HostScopedRepoKey, number>()
  for (const repo of repos) {
    if (typeof repo.hiddenAt === 'number') {
      hidden.set(getRepoHostIdentityForParts(repo.id, getRepoExecutionHostId(repo)), repo.hiddenAt)
    }
  }
  return (repo: SectionRepo, hostId = getRepoExecutionHostId(repo)) =>
    hidden.get(getRepoHostIdentityForParts(repo.id, hostId))
}

export function useWorkspaceSections(args: {
  displayWorktrees: Worktree[]
  /** Every row the host has, including those listed elsewhere (a Bots section); defaults to displayWorktrees. */
  allHostRows?: readonly Worktree[]
  hostContextOf: WorktreeHostContextOf
  sortMode: WorkspaceSortBy
  filters: FilterState
  search: string
  groupMode: WorkspaceGroupBy
  pinnedIds: Set<string>
  showPinnedInGroups: boolean
  projectCatalog: ProjectSectionCatalog
  searchRepos: readonly HostRepoCatalogRow[]
  /** Every catalog repo on every host, which is what the desktop's filter lists. */
  filterCatalogRepos: readonly SectionRepo[]
  collapsedGroups: Set<string>
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  /** Each repo's host, for rows that predate their own hostId. */
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>
  /** The stores the list spans, so a parent on another machine nests its children. */
  lineageStores?: MobileLineageStores
}): {
  sections: Section[]
  rawSections: Section[]
  searchWithFilters: (filters: FilterState) => Section[]
  uniqueRepos: WorkspaceSectionRepo[]
  repoById: ReadonlyMap<string, SectionRepo>
} {
  const t = useMobileTranslation()
  const {
    displayWorktrees,
    allHostRows,
    hostContextOf,
    sortMode,
    filters,
    search,
    groupMode,
    pinnedIds,
    showPinnedInGroups,
    projectCatalog,
    searchRepos,
    filterCatalogRepos,
    collapsedGroups,
    workspaceStatuses,
    repoHostIdByRepoId,
    lineageStores
  } = args

  const uniqueRepos = useMemo(
    () => buildFilterRepos(filterCatalogRepos, displayWorktrees, t),
    [filterCatalogRepos, displayWorktrees, t]
  )

  const repoById = useMemo(
    () => buildSectionRepoMap(projectCatalog.repos, displayWorktrees, t),
    [projectCatalog.repos, displayWorktrees, t]
  )

  const isSearching = search.trim().length > 0
  const isSearchPlaceholderHidden = useMemo(() => {
    if (!isSearching) {
      return undefined
    }
    const hiddenAt = indexSearchHiddenAt(searchRepos)
    return (repo: SectionRepo) => hiddenAt(repo) !== undefined
  }, [isSearching, searchRepos])

  const buildPlan = useCallback(
    (rowFilters: FilterState) =>
      buildMobileWorkspacePlan({
        t,
        worktrees: displayWorktrees,
        sortMode,
        filters: rowFilters,
        search,
        groupMode,
        pinnedIds,
        isSearchPlaceholderHidden,
        projectCatalog: withoutProjectsListedElsewhere(
          projectCatalog,
          displayWorktrees,
          allHostRows
        ),
        workspaceStatuses,
        showPinnedInGroups,
        repoHostIdByRepoId,
        lineageStores
      }),
    [
      repoHostIdByRepoId,
      lineageStores,
      displayWorktrees,
      allHostRows,
      sortMode,
      search,
      groupMode,
      pinnedIds,
      projectCatalog,
      isSearchPlaceholderHidden,
      workspaceStatuses,
      showPinnedInGroups,
      t
    ]
  )

  const plan = useMemo(() => buildPlan(filters), [buildPlan, filters])
  const searchWithFilters = useCallback(
    (next: FilterState) => buildPlan(next).render(collapsedGroups, hostContextOf),
    [buildPlan, collapsedGroups, hostContextOf]
  )
  const rawSections = useMemo(
    () => plan.render(collapsedGroups, hostContextOf),
    [plan, collapsedGroups, hostContextOf]
  )

  const sections = useMemo(
    () =>
      isSearching
        ? rawSections
        : rawSections.map((s) => ({
            ...s,
            data: collapsedGroups.has(s.key) ? [] : s.data
          })),
    [rawSections, collapsedGroups, isSearching]
  )

  return { sections, rawSections, uniqueRepos, repoById, searchWithFilters }
}
