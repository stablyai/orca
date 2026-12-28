import { useCallback, useMemo } from 'react'
import { withoutProjectsListedElsewhere } from './project-sections/projects-listed-elsewhere'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { WorkspaceStatusDefinition } from '../../../src/shared/worktree/types'
import {
  getRepoExecutionHostId,
  normalizeExecutionHostId,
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
import {
  getMobileWorkspaceLineageChildren,
  type MobileLineageStores
} from './agent-lineage/mobile-workspace-lineage'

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
  /** While repo.list is restored, use the installed project catalog for visibility. */
  projectVisibilityOnly: boolean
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
  searchWithFilters: (
    filters: FilterState,
    visible?: Set<string>,
    ignoreGroupNames?: boolean,
    inherited?: Set<string>
  ) => Section[]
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
  const projectVisibilityOnly = isSearching && args.projectVisibilityOnly
  const isSearchPlaceholderHidden = useMemo(() => {
    if (!isSearching) {
      return undefined
    }
    const hiddenAt = indexSearchHiddenAt(searchRepos)
    return (repo: SectionRepo) => hiddenAt(repo) !== undefined
  }, [isSearching, searchRepos])

  // The all-host order records each id's first position. Later copies can have different titles.
  const sharedRepoIds = useMemo(() => {
    const order = projectCatalog.repoOrder
    if (
      !isSearching ||
      groupMode !== 'repo' ||
      !order ||
      order.size === filterCatalogRepos.length
    ) {
      return undefined
    }
    return new Set(
      filterCatalogRepos
        .filter((repo, index) => order.get(repo.id) !== index)
        .map((repo) => repo.id)
    )
  }, [isSearching, groupMode, projectCatalog.repoOrder, filterCatalogRepos])

  // Only selected computers can occupy a project during search. Keep every row
  // for lineage and sorting, and count Bots and filtered rows before filtering.
  const placeholderRows = useMemo(() => {
    if (!isSearching || groupMode !== 'repo' || !filters.visibleHostIds) {
      return { shown: displayWorktrees, all: allHostRows }
    }
    const hosts = new Set(filters.visibleHostIds)
    const owners = new Map<string, ExecutionHostId | null>()
    for (const repo of searchRepos) {
      const host = getRepoExecutionHostId(repo)
      const previous = owners.get(repo.id)
      owners.set(repo.id, previous === undefined || previous === host ? host : null)
    }
    const counts = (row: Worktree) => {
      const host = normalizeExecutionHostId(row.hostId) ?? owners.get(row.repoId)
      return !host || hosts.has(host)
    }
    const shown = displayWorktrees.filter(counts)
    return { shown, all: allHostRows === displayWorktrees ? shown : allHostRows?.filter(counts) }
  }, [isSearching, groupMode, filters.visibleHostIds, searchRepos, displayWorktrees, allHostRows])

  const listedCatalog = useMemo(
    () =>
      withoutProjectsListedElsewhere(projectCatalog, placeholderRows.shown, placeholderRows.all),
    [projectCatalog, placeholderRows]
  )
  // The visible list and relaxed search can have different parents, but typing changes neither.
  const lineageFor = useMemo(() => {
    const byProjects = new WeakMap<readonly string[], Map<string, Worktree[]>>()
    const hasParents = displayWorktrees.some(
      (row) => row.parentWorktreeId || row.workspaceLineage || row.crossStoreParent
    )
    return (...args: Parameters<typeof getMobileWorkspaceLineageChildren<Worktree>>) => {
      const [rows, stores, ids, ...overrides] = args
      if (
        rows !== displayWorktrees ||
        stores !== lineageStores ||
        !ids ||
        overrides.some(Boolean)
      ) {
        return getMobileWorkspaceLineageChildren(...args)
      }
      let children = byProjects.get(ids)
      if (!children) {
        children = hasParents
          ? getMobileWorkspaceLineageChildren(...args)
          : new Map<string, Worktree[]>()
        byProjects.set(ids, children)
      }
      return children
    }
  }, [displayWorktrees, lineageStores])

  const buildPlan = useCallback(
    (rowFilters: FilterState, allowUnconfirmed = false, inherited?: Set<string>) =>
      buildMobileWorkspacePlan({
        t,
        worktrees: displayWorktrees,
        sortMode,
        filters: rowFilters,
        search,
        groupMode,
        pinnedIds,
        isSearchPlaceholderHidden,
        allowUnconfirmed,
        inherited,
        placeholderWorktrees: placeholderRows.shown,
        sharedRepoIds,
        projectCatalog: listedCatalog,
        workspaceStatuses,
        showPinnedInGroups,
        repoHostIdByRepoId,
        lineageStores,
        lineageFor
      }),
    [
      repoHostIdByRepoId,
      lineageFor,
      lineageStores,
      displayWorktrees,
      placeholderRows,
      sharedRepoIds,
      sortMode,
      search,
      groupMode,
      pinnedIds,
      listedCatalog,
      isSearchPlaceholderHidden,
      workspaceStatuses,
      showPinnedInGroups,
      t
    ]
  )

  const plan = useMemo(
    () => buildPlan(filters, projectVisibilityOnly),
    [buildPlan, filters, projectVisibilityOnly]
  )
  const searchWithFilters = useCallback(
    (
      next: FilterState,
      _visible?: Set<string>,
      _ignoreGroupNames?: boolean,
      inherited?: Set<string>
    ) => buildPlan(next, projectVisibilityOnly, inherited).render(collapsedGroups, hostContextOf),
    [buildPlan, projectVisibilityOnly, collapsedGroups, hostContextOf]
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
