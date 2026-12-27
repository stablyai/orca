import { useCallback, useMemo } from 'react'
import { changedWorkspaceRowFilters } from '../../../../src/shared/workspace-view/workspace-row-filters'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { getHostContextLabel } from '../../../../src/shared/worktree/row-display/host-context-labels'
import { repoIconFeedKey } from '../../../../src/shared/sidebar-list/catalog/repo-icon-data-urls-contract'
import type { SidebarFeedCatalog } from '../../../../src/shared/sidebar-list/catalog/sidebar-feed-catalog'
import type { DesktopSidebarFacts } from '../../../../src/shared/sidebar-list/feed-facts/desktop-sidebar-facts'
import type { SidebarFeedDomains } from '../../../../src/shared/sidebar-list/feed/sidebar-feed-domains'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo
} from '../../../../src/shared/sidebar-list/sections/project-section-grouping'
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
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '../../../../src/shared/repository/repo-host-identity'
import {
  filterProjectGroupsForVisibleHosts,
  getVisibleSidebarHostIdSet
} from '../../../../src/shared/sidebar-list/hosts/host-filtering'
import type { MobileViewState } from '../../worktree/workspace-list/workspace-view-settings'
import type { HostRepoCatalogRow } from '../host-screen-reply-schema'
import { indexSearchHiddenAt } from '../../worktree/use-workspace-sections'
import {
  buildProjectGroupSearchScope,
  EMPTY_COLLAPSED_GROUPS
} from '../../worktree/workspace-list/workspace-list-search'
import { getRowHostId } from '../../../../src/shared/sidebar-list/hosts/host-section-rows'
import { folderWorkspaceKey } from '../../../../src/shared/workspace/identity/workspace-scope'
import {
  matchesSelectedHost,
  searchFeedCatalog,
  sharedPlaceholders,
  sharesProjectSection
} from './host-sidebar-search-catalog'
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

type HostFeedSectionInputs = Omit<
  HostFeedListSources,
  'rows' | 'projectGroups' | 'repos' | 'workspaceLabel'
> & {
  domains: SidebarFeedDomains | null
  searchRepos: readonly HostRepoCatalogRow[]
  projectVisibilityOnly: boolean
  catalog: SidebarFeedCatalog
  view: SidebarFeedView
  botListedIdentities: ReadonlySet<string>
}

function useFeedSearchCatalog({
  domains,
  catalog: allProjects,
  searchRepos,
  projectVisibilityOnly,
  view,
  botListedIdentities: listed,
  search
}: HostFeedSectionInputs) {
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
    return {
      shared,
      hosts,
      merged: sharesProjectSection(domains, allProjects, view.defaultHostId, hosts)
    }
  }, [
    domains,
    allProjects,
    botListedIdentities,
    searching,
    view.defaultHostId,
    view.visibleWorkspaceHostIds,
    view.workspaceHostScope
  ])
  const resolve = useMemo(() => {
    if (!candidates?.shared?.size) {
      return null
    }
    const { shared, hosts } = candidates
    const groups = filterProjectGroupsForVisibleHosts(
      allProjects.projectGroups,
      hosts,
      view.defaultHostId
    )
    const scope = buildProjectGroupSearchScope(groups, allProjects.repos, query)
    const hiddenAt = indexSearchHiddenAt(searchRepos)
    // Trial filters need the same listed projects as the display, even with restored hide markers.
    return (preferred?: ReadonlySet<string>) =>
      searchFeedCatalog(
        shared,
        allProjects,
        view,
        hosts,
        scope,
        hiddenAt,
        projectVisibilityOnly,
        preferred
      )
  }, [candidates, allProjects, view, query, searchRepos, projectVisibilityOnly])
  const resolved = useMemo(() => resolve?.(), [resolve])
  const hasGroupedCopies = !!(resolved?.groupedPlaceholderRepos.size || candidates?.merged)
  const searchesHost = !!(
    hasGroupedCopies &&
    domains &&
    matchesSelectedHost(domains, allProjects, view, query)
  )
  return { searching, botListedIdentities, resolve, resolved, hasGroupedCopies, searchesHost }
}

export function useHostFeedSections(inputs: HostFeedSectionInputs) {
  const {
    domains,
    catalog: allProjects,
    view,
    liveRows,
    hostContextOf,
    repoHostIdByRepoId,
    search,
    lastVisited
  } = inputs
  const { searching, botListedIdentities, resolve, resolved, hasGroupedCopies, searchesHost } =
    useFeedSearchCatalog(inputs)
  const catalog = resolved?.catalog ?? allProjects
  const buildRows = useCallback(
    (filters: FilterState, source = resolved, preferredPlaceholderIds?: ReadonlySet<string>) =>
      domains
        ? buildSidebarFeedRows(
            domains,
            source?.catalog ?? allProjects,
            {
              ...view,
              filters,
              scopeEmptyProjectsToVisibleHosts: searching,
              groupedPlaceholderRepos: source?.groupedPlaceholderRepos,
              fallbackPlaceholderIds: source?.fallbackIds,
              preferredPlaceholderIds
            },
            {
              acceptLegacyLineage: true,
              botListedWorktreeIdentities: botListedIdentities
            }
          ).sectionRows
        : null,
    [domains, allProjects, view, botListedIdentities, searching, resolved]
  )
  // Resolve same-id registrations before building project headers.
  const rows = useMemo(() => buildRows(view.filters), [buildRows, view.filters])
  const narrow = useCallback(
    (items: HostFeedListSources['rows'], source = resolved) =>
      buildHostFeedSections({
        // A filtered-out group can still have an empty project header with no rows to name it.
        rows:
          source && (source.names.size || source.workspaceLabels.size)
            ? items.map((row) => {
                if (row.type !== 'header' || !row.repo || row.count !== 0) {
                  return row
                }
                const label =
                  source.workspaceLabels.get(getRepoHostIdentity(row.repo)) ??
                  (source.names.has(row.repo.id) ? row.repo.displayName : row.label)
                return label === row.label ? row : { ...row, label }
              })
            : items,
        workspaceLabel: source?.workspaceLabels.size
          ? (row) =>
              source.workspaceLabels.get(
                getRepoHostIdentityForParts(row.repoId, row.hostId ?? LOCAL_EXECUTION_HOST_ID)
              )
          : undefined,
        lastVisited,
        liveRows,
        hostContextOf,
        repoHostIdByRepoId,
        search,
        projectGroups: (source?.catalog ?? allProjects).projectGroups,
        repos: (source?.catalog ?? allProjects).repos
      }),
    [lastVisited, liveRows, hostContextOf, repoHostIdByRepoId, search, allProjects, resolved]
  )
  const searchSections = useCallback(
    (items: HostFeedListSources['rows'], filters: FilterState) => {
      const shown = narrow(items)
      if (!resolved?.matchingFallbacks.size) {
        return shown
      }
      // A confirmed header wins only if its title, host or enclosing group survived the search.
      const missing = new Set<string>()
      for (const row of items) {
        if (row.type === 'header' && row.repo && row.count === 0) {
          missing.add(row.collapseKey ?? row.key)
        }
      }
      for (const section of shown) {
        missing.delete(section.collapseKey ?? section.key)
      }
      if (!missing.size) {
        return shown
      }
      const projects = buildProjectGroupingIndex(catalog.projectGrouping)
      const preferred = new Set<string>()
      for (const id of resolved.matchingFallbacks.keys()) {
        const project = getProjectGroupingForRepo(id, resolved.matchingFallbacks, projects)
        if (missing.has(project.key)) {
          preferred.add(id)
        }
      }
      if (!preferred.size || !resolve) {
        return shown
      }
      const retry = resolve(preferred)
      const matches = new Set(preferred)
      const projectsToKeep = new Set<string>()
      const workspacesToKeep = new Set<string>()
      for (const { repo, data } of shown) {
        if (repo && !resolved.isFallback(repo)) {
          matches.add(repo.id)
          if (!data.length) {
            projectsToKeep.add(getRepoHostIdentity(repo))
          }
        }
        for (const { row } of data) {
          workspacesToKeep.add(composeWorktreeHostIdentity(row.hostId, row.worktreeId))
        }
      }
      // Regrouping can rename a project or remove the host header its workspaces matched.
      const retried = narrow(buildRows(filters, retry, matches) ?? [], retry)
      for (const { repo, data } of retried) {
        if (repo) {
          projectsToKeep.delete(getRepoHostIdentity(repo))
        }
        for (const { row } of data) {
          workspacesToKeep.delete(composeWorktreeHostIdentity(row.hostId, row.worktreeId))
        }
      }
      return projectsToKeep.size || workspacesToKeep.size ? shown : retried
    },
    [narrow, resolved, resolve, catalog, buildRows]
  )
  const sections = useMemo(
    () => (rows ? searchSections(rows, view.filters) : null),
    [rows, searchSections, view.filters]
  )
  // Typing changes the search, but normally not the rows behind the relaxed filters.
  const searchRowsFor = useMemo(() => {
    let previous: { filters: FilterState; rows: HostFeedListSources['rows'] } | undefined
    return (filters: FilterState) => {
      if (!previous || Object.keys(changedWorkspaceRowFilters(previous.filters, filters)).length) {
        previous = { filters, rows: buildRows(filters) ?? [] }
      }
      return previous.rows
    }
  }, [buildRows])
  const searchWithFilters = useCallback(
    (filters: FilterState, visible?: Set<string>) => {
      const items = searchRowsFor(filters)
      if (visible) {
        for (const row of items) {
          if (row.type === 'item' || row.type === 'folder-workspace') {
            const host = getRowHostId(row, LOCAL_EXECUTION_HOST_ID)
            const id =
              row.type === 'item' ? row.worktree.id : folderWorkspaceKey(row.folderWorkspace.id)
            visible.add(composeWorktreeHostIdentity(host ?? LOCAL_EXECUTION_HOST_ID, id))
          }
        }
      }
      const hits = searchSections(items, filters)
      // A restored copy can keep its filter active but cannot itself be suggested.
      return resolved?.hasFallbacks
        ? hits.filter(
            ({ repo, count, data }) =>
              !repo || count !== 0 || data.length > 0 || !resolved.isFallback(repo)
          )
        : hits
    },
    [searchRowsFor, searchSections, resolved]
  )
  return { sections, searchWithFilters, hasGroupedCopies, searchesHost }
}
