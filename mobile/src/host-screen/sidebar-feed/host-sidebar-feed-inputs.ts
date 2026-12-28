import { useCallback, useMemo } from 'react'
import { NON_ASCII } from '../../../../src/shared/quick-open/quick-open-path-search'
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
  localSearchCandidates,
  matchesSelectedHost,
  searchFeedCatalog,
  sharedPlaceholders,
  sharesProjectSection
} from './host-sidebar-search-catalog'
import {
  indexLiveRows,
  prepareHostFeedSections,
  type HostFeedListSources
} from './host-sidebar-feed-sections'
import type {
  FilterState,
  SectionRepo,
  Worktree
} from '../../worktree/workspace-list/workspace-list-types'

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
  'rows' | 'projectGroups' | 'repos' | 'workspaceLabel' | 'liveRowOf'
> & {
  liveRows: readonly Worktree[]
  search: string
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
  const scopeFor = useMemo(() => {
    if (!candidates?.shared?.size) {
      return null
    }
    const { shared, hosts } = candidates
    const groups = filterProjectGroupsForVisibleHosts(
      allProjects.projectGroups,
      hosts,
      view.defaultHostId
    )
    const copies = allProjects.repos.filter((repo) => shared.has(repo.id))
    // A different query only reassigns copies when a group or checkout name match changes.
    let last: { key: string; scope: ReturnType<typeof buildProjectGroupSearchScope> } | undefined
    return (term: string) => {
      const scope = buildProjectGroupSearchScope(groups, allProjects.repos, term)
      const key = JSON.stringify([[...scope.matchedGroupIds], copies.map(scope.matchesRepoName)])
      if (!last || last.key !== key) {
        last = { key, scope }
      }
      return last.scope
    }
  }, [candidates, allProjects, view.defaultHostId])
  const scope = useMemo(() => scopeFor?.(query), [scopeFor, query])
  const resolve = useMemo(() => {
    if (!scope || !candidates?.shared) {
      return null
    }
    const { shared, hosts } = candidates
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
  }, [candidates, allProjects, view, scope, searchRepos, projectVisibilityOnly])
  const resolved = useMemo(() => resolve?.(), [resolve])
  const hasGroupedCopies = !!(resolved?.groupedPlaceholderRepos.size || candidates?.merged)
  const searchesHost = !!(
    hasGroupedCopies &&
    domains &&
    matchesSelectedHost(domains, allProjects, view, query)
  )
  return { searching, botListedIdentities, resolve, resolved, hasGroupedCopies, searchesHost }
}

function useFeedRows(
  inputs: HostFeedSectionInputs,
  searchCatalog: ReturnType<typeof useFeedSearchCatalog>
) {
  const { domains, catalog: allProjects, view } = inputs
  const { searching, botListedIdentities, resolved, hasGroupedCopies } = searchCatalog
  const catalog = resolved?.catalog ?? allProjects
  const scopeEmptyProjectsToVisibleHosts =
    searching &&
    (view.visibleWorkspaceHostIds !== null || view.workspaceHostScope !== ALL_EXECUTION_HOSTS_SCOPE)
  const buildRows = useCallback(
    (
      filters: FilterState,
      source = resolved,
      preferredPlaceholderIds?: ReadonlySet<string>,
      feed = domains
    ) =>
      feed
        ? buildSidebarFeedRows(
            feed,
            source?.catalog ?? allProjects,
            {
              ...view,
              filters,
              scopeEmptyProjectsToVisibleHosts,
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
    [domains, allProjects, view, botListedIdentities, scopeEmptyProjectsToVisibleHosts, resolved]
  )
  const rowsFor = useMemo(() => {
    type Rows = HostFeedListSources['rows']
    let visible: Rows | undefined
    let trial:
      | {
          prefix: string
          feed: SidebarFeedDomains
          empty?: boolean
          projection?: { filters: FilterState; rows: Rows }
        }
      | undefined
    return (query: string, filters?: FilterState): Rows => {
      if (!query) {
        trial = undefined
      }
      if (!filters && visible) {
        return visible
      }
      if (!domains || !query) {
        return (visible ??= buildRows(view.filters) ?? [])
      }
      // A composed character can change a previous match. Only a plain ASCII
      // extension is guaranteed to keep the same candidates or a subset.
      if (
        !trial ||
        (trial.prefix &&
          query !== trial.prefix &&
          (NON_ASCII.test(query) || !query.startsWith(trial.prefix)))
      ) {
        const feed =
          resolved || hasGroupedCopies
            ? domains
            : localSearchCandidates(domains, catalog, view, query)
        trial = { feed, prefix: feed === domains ? '' : query }
      }
      const { feed, projection } = trial
      const project = (next: FilterState) =>
        feed !== domains && !feed.workspaces.size
          ? []
          : (buildRows(next, resolved, undefined, feed) ?? [])
      if (!filters) {
        // A cold search can skip a full replan only when the desktop filters
        // leave no possible match. Real rows always use the full section order.
        if (
          feed !== domains &&
          (trial.empty || !project(view.filters).some((row) => row.type === 'item'))
        ) {
          trial.empty = true
          return []
        }
        return (visible ??= buildRows(view.filters) ?? [])
      }
      if (
        projection &&
        !Object.keys(changedWorkspaceRowFilters(projection.filters, filters)).length
      ) {
        return projection.rows
      }
      const rows = project(filters)
      trial.projection = { filters, rows }
      return rows
    }
  }, [domains, view, buildRows, resolved, hasGroupedCopies, catalog])
  return { catalog, buildRows, rowsFor }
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
  const searchCatalog = useFeedSearchCatalog(inputs)
  const { resolve, resolved, hasGroupedCopies, searchesHost } = searchCatalog
  const { catalog, buildRows, rowsFor } = useFeedRows(inputs, searchCatalog)
  const query = search.trim().toLowerCase()
  const rows = domains ? rowsFor(query) : null
  const ready = domains !== null
  const liveRowOf = useMemo(
    () => indexLiveRows(ready ? liveRows : [], repoHostIdByRepoId),
    [ready, liveRows, repoHostIdByRepoId]
  )
  const prepare = useCallback(
    (items: HostFeedListSources['rows'], source = resolved) =>
      prepareHostFeedSections({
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
        liveRowOf,
        hostContextOf,
        repoHostIdByRepoId,
        projectGroups: (source?.catalog ?? allProjects).projectGroups,
        repos: (source?.catalog ?? allProjects).repos
      }),
    [lastVisited, liveRowOf, hostContextOf, repoHostIdByRepoId, allProjects, resolved]
  )
  // Reuse the phone rows while typing. Live data and catalog changes invalidate the projection.
  const narrow = useMemo(() => {
    const projections = new WeakMap<HostFeedListSources['rows'], ReturnType<typeof prepare>>()
    return (
      items: HostFeedListSources['rows'],
      query: string,
      ignoreGroupNames = false,
      inherited?: Set<string>
    ) => {
      let filter = projections.get(items)
      if (!filter) {
        filter = prepare(items)
        projections.set(items, filter)
      }
      return filter(query, ignoreGroupNames, inherited)
    }
  }, [prepare])
  const searchSections = useCallback(
    (
      items: HostFeedListSources['rows'],
      filters: FilterState,
      ignoreGroupNames = false,
      inherited?: Set<string>
    ) => {
      const shown = narrow(items, search, ignoreGroupNames, inherited)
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
      const retriedInherited = inherited && new Set<string>()
      const retried = prepare(buildRows(filters, retry, matches) ?? [], retry)(
        search,
        ignoreGroupNames,
        retriedInherited
      )
      for (const { repo, data } of retried) {
        if (repo) {
          projectsToKeep.delete(getRepoHostIdentity(repo))
        }
        for (const { row } of data) {
          workspacesToKeep.delete(composeWorktreeHostIdentity(row.hostId, row.worktreeId))
        }
      }
      if (projectsToKeep.size || workspacesToKeep.size) {
        return shown
      }
      if (inherited && retriedInherited) {
        inherited.clear()
        for (const key of retriedInherited) {
          inherited.add(key)
        }
      }
      return retried
    },
    [narrow, search, resolved, resolve, catalog, buildRows, prepare]
  )
  const sections = useMemo(
    () => (rows ? searchSections(rows, view.filters) : null),
    [rows, searchSections, view.filters]
  )
  const searchWithFilters = useCallback(
    (
      filters: FilterState,
      visible?: Set<string>,
      ignoreGroupNames = false,
      inherited?: Set<string>
    ) => {
      const items = rowsFor(query, filters)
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
      return searchSections(items, filters, ignoreGroupNames, inherited)
    },
    [rowsFor, searchSections, query]
  )
  return { sections, searchWithFilters, hasGroupedCopies, searchesHost }
}
