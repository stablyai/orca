import { useCallback, useMemo } from 'react'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostIdOrDefault,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { getHostContextLabel } from '../../../../src/shared/worktree/row-display/host-context-labels'
import { repoIconFeedKey } from '../../../../src/shared/sidebar-list/catalog/repo-icon-data-urls-contract'
import type { SidebarFeedCatalog } from '../../../../src/shared/sidebar-list/catalog/sidebar-feed-catalog'
import type { DesktopSidebarFacts } from '../../../../src/shared/sidebar-list/feed-facts/desktop-sidebar-facts'
import type { SidebarFeedDomains } from '../../../../src/shared/sidebar-list/feed/sidebar-feed-domains'
import {
  buildSidebarFeedRows,
  type SidebarFeedView
} from '../../../../src/shared/sidebar-list/feed/sidebar-feed-rows'
import type { ProjectOrderBy } from '../../../../src/shared/ui-chrome/ui-chrome-types'
import {
  composeWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../src/shared/worktree/host-qualified-identity'
import { isWorktreeRetiredByRemoval } from '../../../../src/shared/worktree/removal/removal-visibility'
import {
  indexHiddenProjects,
  isRepoHiddenFromProjects
} from '../../../../src/shared/project/catalog/hidden-projects'
import type { Repo } from '../../../../src/shared/repository/repo-types'
import {
  filterReposForVisibleHosts,
  getVisibleSidebarHostIdSet
} from '../../../../src/shared/sidebar-list/hosts/host-filtering'
import type { MobileViewState } from '../../worktree/workspace-list/workspace-view-settings'
import type { HostRepoCatalogRow } from '../host-screen-reply-schema'
import { indexSearchHiddenAt } from '../../worktree/use-workspace-sections'
import {
  buildProjectGroupSearchScope,
  EMPTY_COLLAPSED_GROUPS
} from '../../worktree/workspace-list/workspace-list-search'
import { buildHostFeedSections, type HostFeedListSources } from './host-sidebar-feed-sections'
import type { FilterState, SectionRepo } from '../../worktree/workspace-list/workspace-list-types'

export function useHostFeedRepoMap(
  repos: readonly SectionRepo[],
  desktopRepos: readonly SectionRepo[],
  iconIds: ReadonlyMap<string, string> | undefined,
  iconDataUrls: ReadonlyMap<string, string | null>
): Map<string, SectionRepo> {
  return useMemo(() => {
    // The desktop's repo.list carries uploads that the served catalog withholds.
    const hostIcons = new Map(desktopRepos.map((repo) => [repoIconFeedKey(repo), repo.repoIcon]))
    return new Map(
      repos.map((repo) => {
        const key = repoIconFeedKey(repo)
        const iconId = iconIds?.get(key)
        const dataUrl = iconId ? iconDataUrls.get(iconId) : undefined
        const repoIcon = dataUrl
          ? { type: 'image', src: dataUrl }
          : (repo.repoIcon ?? hostIcons.get(key))
        return [repo.id, { ...repo, repoIcon }]
      })
    )
  }, [repos, desktopRepos, iconIds, iconDataUrls])
}

// Mirror desktop UI/settings into the shared sidebar builder; resolved all-host scope matches desktop legacy scope.
export function buildHostFeedView(args: {
  view: MobileViewState
  projectOrderBy: ProjectOrderBy
  desktop: DesktopSidebarFacts | null
  hostPlatform: NodeJS.Platform | null
  ignoreCollapsed?: boolean
}): SidebarFeedView {
  const { view, desktop, hostPlatform, ignoreCollapsed } = args
  const hostLabelOverrides = new Map<ExecutionHostId, string>(
    Object.entries(desktop?.hostLabels ?? {}).flatMap(([hostId, label]) => {
      const id = normalizeExecutionHostId(hostId)
      return id ? [[id, label] as const] : []
    })
  )
  return {
    groupBy: view.groupBy,
    sortBy: view.sortBy,
    projectOrderBy: args.projectOrderBy,
    collapsedGroups: ignoreCollapsed ? EMPTY_COLLAPSED_GROUPS : new Set(view.collapsedGroups),
    filters: view.filters,
    workspaceHostScope: ALL_EXECUTION_HOSTS_SCOPE,
    visibleWorkspaceHostIds: view.filters.visibleHostIds,
    workspaceStatuses: view.workspaceStatuses,
    pinnedDisplayPolicy: desktop?.showPinnedInGroups ? 'duplicate-in-groups' : 'single-location',
    defaultHostId: normalizeExecutionHostId(desktop?.focusedHostId) ?? LOCAL_EXECUTION_HOST_ID,
    hostLabelOverrides,
    // Null platform names no OS ("This computer"); the phone's own never stands in for it.
    localHostLabel: getHostContextLabel(LOCAL_EXECUTION_HOST_ID, { hostPlatform })
  }
}

type SharedPlaceholder = { last: number; hasWorktrees: boolean; occupied: boolean }

// Grouped projects can keep an empty header even when the feed has workspace records.
function sharedPlaceholders(
  domains: SidebarFeedDomains,
  catalog: SidebarFeedCatalog,
  defaultHostId: ExecutionHostId,
  hosts: ReadonlySet<ExecutionHostId> | null,
  botListedIdentities: ReadonlySet<string>
) {
  const seen = new Set<string>()
  const grouped = new Set<string>()
  const shared = new Map<string, SharedPlaceholder>()
  for (const [index, repo] of catalog.repos.entries()) {
    if (seen.has(repo.id)) {
      shared.set(repo.id, { last: index, hasWorktrees: false, occupied: false })
    }
    seen.add(repo.id)
    if (repo.projectGroupId != null) {
      grouped.add(repo.id)
    }
  }
  if (!shared.size) {
    return null
  }
  for (const row of domains.creations.values()) {
    shared.delete(row.repoId)
  }
  const hidden = indexHiddenProjects(catalog.repos, defaultHostId)
  for (const rows of [domains.workspaces, domains.pairedServerRows]) {
    for (const [key, row] of rows) {
      const candidate = shared.get(row.repoId)
      if (!candidate) {
        continue
      }
      const identity = 'key' in row ? row.key : key
      // Keep excluded registrations for unqualified local rows in the feed index.
      candidate.hasWorktrees = true
      const hostId =
        getExecutionHostIdFromWorktreeHostIdentity(identity) ??
        ('hostId' in row ? normalizeExecutionHostId(row.hostId) : undefined)
      if (hosts && hostId && !hosts.has(hostId)) {
        continue
      }
      candidate.occupied = true
      if (
        !grouped.has(row.repoId) ||
        (!hosts &&
          !botListedIdentities.has(identity) &&
          !row.isArchived &&
          !isWorktreeRetiredByRemoval(row) &&
          !hidden.isRowHidden({ repoId: row.repoId, hostId }))
      ) {
        shared.delete(row.repoId)
      }
    }
  }
  return shared
}

function searchFeedCatalog(
  shared: ReadonlyMap<string, SharedPlaceholder>,
  catalog: SidebarFeedCatalog,
  view: SidebarFeedView,
  hosts: ReadonlySet<ExecutionHostId> | null,
  query: string,
  searchRepos: readonly HostRepoCatalogRow[]
) {
  const scope = buildProjectGroupSearchScope(catalog.projectGroups, catalog.repos, query)
  const hiddenAt = indexSearchHiddenAt(searchRepos)
  const chosen = new Map<string, Repo>()
  const names = new Set<string>()
  const repos = catalog.repos.map((repo) => {
    if (!shared.has(repo.id)) {
      return repo
    }
    if (scope.matchesRepoName(repo)) {
      names.add(repo.id)
    }
    const executionHostId = getRepoExecutionHostIdOrDefault(repo, view.defaultHostId)
    const stamp = repo.hiddenAt ?? hiddenAt(repo, executionHostId)
    return { ...repo, executionHostId, hiddenAt: stamp }
  })
  for (const repo of filterReposForVisibleHosts(repos, hosts, view.defaultHostId)) {
    const candidate = shared.get(repo.id)
    if (
      !candidate ||
      (candidate.occupied && repo.projectGroupId == null) ||
      isRepoHiddenFromProjects(repo)
    ) {
      continue
    }
    if (
      !chosen.has(repo.id) ||
      scope.matchesRepoName(repo) ||
      (repo.projectGroupId != null && scope.matchedGroupIds.has(repo.projectGroupId))
    ) {
      chosen.set(repo.id, repo)
    }
  }
  // Grouping uses the last registration. Keep the others so their hidden rows stay hidden.
  for (const [index, repo] of repos.entries()) {
    const candidate = shared.get(repo.id)
    if (candidate?.hasWorktrees && index < candidate.last && chosen.get(repo.id) === repo) {
      repos[index] = repos[candidate.last]
      repos[candidate.last] = repo
    }
  }
  const { projectGrouping } = catalog
  return {
    names,
    catalog: {
      ...catalog,
      repos: repos.filter(
        (repo) =>
          !chosen.has(repo.id) || chosen.get(repo.id) === repo || shared.get(repo.id)?.hasWorktrees
      ),
      projectGrouping: {
        ...projectGrouping,
        projectHostSetups: projectGrouping.projectHostSetups.filter((setup) => {
          const repo = chosen.get(setup.repoId)
          return !repo || repo.executionHostId === setup.hostId
        })
      }
    }
  }
}

export function useHostFeedSections({
  domains,
  catalog: allProjects,
  searchRepos,
  view,
  botListedIdentities: listed,
  liveRows,
  hostContextOf,
  repoHostIdByRepoId,
  search,
  lastVisited
}: Omit<HostFeedListSources, 'rows' | 'projectGroups' | 'repos'> & {
  domains: SidebarFeedDomains | null
  searchRepos: readonly HostRepoCatalogRow[]
  catalog: SidebarFeedCatalog
  view: SidebarFeedView
  botListedIdentities: ReadonlySet<string>
}) {
  const query = search.trim().toLowerCase()
  const searching = !!query && view.groupBy === 'repo'
  const searchRows = query ? domains?.workspaces : undefined
  // Bots use qualified identities. An older feed can key the same local row as |id.
  const botListedIdentities = useMemo(() => {
    if (!searchRows || !listed.size) {
      return listed
    }
    let aliases: Set<string> | undefined
    for (const identity of listed) {
      if (getExecutionHostIdFromWorktreeHostIdentity(identity) !== LOCAL_EXECUTION_HOST_ID) {
        continue
      }
      const id = getWorktreeIdFromHostIdentity(identity)
      const key = composeWorktreeHostIdentity(undefined, id)
      const row = searchRows.get(key)
      if (row?.hostId === LOCAL_EXECUTION_HOST_ID && row.id === id) {
        aliases ??= new Set(listed)
        aliases.add(key)
      }
    }
    return aliases ?? listed
  }, [listed, searchRows])
  const candidates = useMemo(() => {
    if (!domains || !searching) {
      return null
    }
    const hosts = getVisibleSidebarHostIdSet(view.visibleWorkspaceHostIds, view.workspaceHostScope)
    const shared = sharedPlaceholders(
      domains,
      allProjects,
      view.defaultHostId,
      hosts,
      botListedIdentities
    )
    return shared?.size ? { shared, hosts } : null
  }, [
    domains,
    allProjects,
    botListedIdentities,
    searching,
    view.defaultHostId,
    view.visibleWorkspaceHostIds,
    view.workspaceHostScope
  ])
  const resolved = useMemo(
    () =>
      candidates
        ? searchFeedCatalog(
            candidates.shared,
            allProjects,
            view,
            candidates.hosts,
            query,
            searchRepos
          )
        : null,
    [candidates, allProjects, view, query, searchRepos]
  )
  const catalog = resolved?.catalog ?? allProjects
  const buildRows = useCallback(
    (filters: FilterState) =>
      domains
        ? buildSidebarFeedRows(
            domains,
            catalog,
            { ...view, filters, scopeEmptyProjectsToVisibleHosts: searching },
            {
              acceptLegacyLineage: true,
              botListedWorktreeIdentities: botListedIdentities
            }
          ).sectionRows
        : null,
    [domains, catalog, view, botListedIdentities, searching]
  )
  // Only ambiguous empty projects need the query before grouping.
  const rows = useMemo(() => buildRows(view.filters), [buildRows, view.filters])
  const narrow = useCallback(
    (items: HostFeedListSources['rows']) =>
      buildHostFeedSections({
        // A shared project title can come from the other host, even when its repo is hidden.
        rows: resolved?.names.size
          ? items.map((row) =>
              row.type === 'header' &&
              row.count === 0 &&
              row.repo &&
              resolved.names.has(row.repo.id)
                ? { ...row, label: row.repo.displayName }
                : row
            )
          : items,
        lastVisited,
        liveRows,
        hostContextOf,
        repoHostIdByRepoId,
        search,
        projectGroups: catalog.projectGroups,
        repos: catalog.repos
      }),
    [lastVisited, liveRows, hostContextOf, repoHostIdByRepoId, search, catalog, resolved]
  )
  const sections = useMemo(() => (rows ? narrow(rows) : null), [rows, narrow])
  const searchWithFilters = useCallback(
    (filters: FilterState) => narrow(buildRows(filters) ?? []),
    [buildRows, narrow]
  )
  return { sections, searchWithFilters }
}
