import { projectGroupIdFromRepoId } from '../../../../src/shared/folder-workspaces/folder-workspace-worktree'
import { workspaceSearchProject } from '../../../../src/shared/workspace-view/workspace-view-ui-fields'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../src/shared/quick-open/quick-open-path-search'
import { useCallback, useMemo, useState } from 'react'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../src/shared/sidebar-list/feed/sidebar-inputs-switch'
import type { ProjectOrderBy } from '../../../../src/shared/ui-chrome/ui-chrome-types'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useKeptByKey } from '../../hooks/use-kept-by-key'
import { filteredWorkspaceMatches, type PublishedProjects } from './filtered-workspace-matches'
import { useHostProjectCatalog } from './use-host-project-catalog'
import { useWorkspaceSections } from '../../worktree/use-workspace-sections'
import {
  buildFilterRepos,
  type WorkspaceSectionRepo
} from '../../worktree/repositories/workspace-filter-repos'
import type {
  FilterState,
  Section,
  SectionRepo,
  Worktree
} from '../../worktree/workspace-list/workspace-list-types'
import type { WorktreeHostContextOf } from '../../worktree/row-presentation/worktree-host-context-labels'
import type { MobileLineageStores } from '../../worktree/agent-lineage/mobile-workspace-lineage'
import { useLastVisitedWorktreeOnHost } from '../../worktree/navigation/use-last-visited-worktree-on-host'
import { rowFiltersForView } from '../../worktree/workspace-list/workspace-view-settings'
import { buildSidebarFeedCatalog } from '../../../../src/shared/sidebar-list/catalog/sidebar-feed-catalog'
import {
  buildHostFeedView,
  useHostFeedRepoMap,
  useHostFeedSections
} from '../sidebar-feed/host-sidebar-feed-inputs'
import { buildPreFeedSections } from '../sidebar-feed/host-sidebar-feed-sections'
import type { SearchRepoCatalog } from '../catalog/use-host-repo-metadata'
import { useHostRepoIconDataUrls } from '../catalog/use-host-repo-icon-data-urls'
import type { HostSidebarFeed } from '../sidebar-feed/use-host-sidebar-feed'
import type { HostScreenState } from '../use-host-screen-state'
import { isProjectListRow, type HostBotListing } from '../../bots/host-bot-sections'
import { useHostBotSections } from '../../bots/use-host-bot-sections'
import { useHostBotsShownAll } from '../../bots/host-bots-shown-all-store'
import { drawnHostBotSections } from '../../bots/host-bots-cap'
import type { LastVisitedWorktreeOnHost } from '../../worktree/row-presentation/host-list-highlight'
import { indexHiddenProjects } from '../../../../src/shared/project/catalog/hidden-projects'
import { getRepoHostIdentityForParts } from '../../../../src/shared/repository/repo-host-identity'
import {
  getRepoExecutionHostIdOrDefault,
  normalizeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

export type HostListSectionsInputs = {
  client: RpcClient | null
  connected: boolean
  hostId: string | undefined
  /** Null in a build that lists without the feed. */
  feed: HostSidebarFeed | null
  projectCatalogReady: boolean
  repoCatalog: SearchRepoCatalog
  displayWorktrees: Worktree[]
  hostContextOf: WorktreeHostContextOf
  /** The desktop's platform, which names its own host; never the phone's. */
  hostPlatform: NodeJS.Platform | null
  /** The host's own store identity (status.get), for parents on another machine. */
  hostInstallationId: string | undefined
  /** The paired host's capabilities, which say whether it relays a server's reads. */
  hostCapabilities: readonly string[]
  state: HostScreenState
  /** Each host's bots, which lead the list in place of their folder rows. */
  bots: readonly HostBotListing[]
  /** First bot reads or relay discovery are still in flight for this screen. */
  botsLoading?: boolean
  /** Relay discovery completed with no fresh snapshot for this connection. */
  botsDiscoveryFailed?: boolean
  /** A phone's list caps its Bots section so workspaces start on screen one; a sidebar lists every bot. */
  capBots: boolean
  /** Incremented by pull-to-refresh so failed repo icons retry immediately. */
  refreshGeneration?: number
  /** True while a kept-mounted embedded sidebar is collapsed off-screen. */
  hidden?: boolean
}

// What the list builders read beyond the screen's inputs: the rows the Bots sections take, and this phone's highlight.
type BaseListInputs = HostListSectionsInputs & {
  /** The host's rows before the Bots sections took theirs. */
  allHostRows: readonly Worktree[]
  botListedIdentities: ReadonlySet<string>
  lastVisited: LastVisitedWorktreeOnHost | null
}

export type HostListSections = {
  sections: Section[]
  rawSections: Section[]
  searchWithFilters: (
    filters: FilterState,
    visible?: Set<string>,
    ignoreGroupNames?: boolean,
    inherited?: Set<string>
  ) => Section[]
  hasGroupedCopies?: boolean
  searchesHost?: boolean
  filteredMatches?: ReturnType<typeof filteredWorkspaceMatches>
  uniqueRepos: WorkspaceSectionRepo[]
  hiddenProjects: ReturnType<typeof indexHiddenProjects>
  /** Null when only a closed window’s grouping is available. */
  publishedProjects: PublishedProjects | null
  repoById: ReadonlyMap<string, SectionRepo>
  collapsedGroups: Set<string>
  projectOrderBy: ProjectOrderBy
  /** A search's paused bots the Bot options hide, when they are its only bot matches. */
  pausedBotMatches?: number
  /** Lists those paused bots for this search. */
  showPausedBots?: () => void
}

function useCollapsedGroups(state: HostScreenState): Set<string> {
  return useMemo(() => new Set(state.view.collapsedGroups), [state.view.collapsedGroups])
}

function usePublishedProjects(
  repos: readonly SectionRepo[],
  groups: PublishedProjects['groups'],
  defaultHostId: ExecutionHostId,
  retainedWindowSnapshot: boolean | undefined
): PublishedProjects | null {
  return useMemo(() => {
    // A closed window can still supply the names and groups used by search.
    // Keep those exact labels for comparison against the live project store.
    const projects = new Map<string, SectionRepo>()
    for (const repo of repos) {
      const hostId = getRepoExecutionHostIdOrDefault(repo, defaultHostId)
      projects.set(getRepoHostIdentityForParts(repo.id, hostId), repo)
    }
    return { repos: projects, groups, retained: retainedWindowSnapshot === true }
  }, [repos, groups, defaultHostId, retainedWindowSnapshot])
}

function useFilterRepos(
  catalogRepos: readonly SectionRepo[],
  displayWorktrees: Worktree[]
): WorkspaceSectionRepo[] {
  const t = useMobileTranslation()
  return useMemo(
    () => buildFilterRepos(catalogRepos, displayWorktrees, t),
    [catalogRepos, displayWorktrees, t]
  )
}

/** The stores the host's list spans, by the identities the host checked. */
function useLineageStores({
  hostInstallationId,
  state
}: Pick<HostListSectionsInputs, 'hostInstallationId' | 'state'>): MobileLineageStores {
  const servers = state.serverWorkspaces.lineageHosts ?? state.serverWorkspaces.hosts
  return useMemo(
    () => ({ ownInstallationId: hostInstallationId, servers }),
    [hostInstallationId, servers]
  )
}

function useLegacyHostListSections(inputs: BaseListInputs): HostListSections {
  const { displayWorktrees, allHostRows, hostContextOf, state } = inputs
  const projectCatalog = useHostProjectCatalog(state)
  const collapsedGroups = useCollapsedGroups(state)
  const rowFilters = useMemo(() => rowFiltersForView(state.view), [state.view])
  const lineageStores = useLineageStores(inputs)
  const sectionsResult = useWorkspaceSections({
    displayWorktrees,
    allHostRows,
    hostContextOf,
    sortMode: state.view.sortBy,
    filters: rowFilters,
    search: state.search,
    groupMode: state.view.groupBy,
    pinnedIds: state.pinnedIds,
    showPinnedInGroups: state.showPinnedInGroups,
    projectCatalog,
    searchRepos: inputs.repoCatalog.repos,
    projectVisibilityOnly: !inputs.repoCatalog.confirmed,
    filterCatalogRepos: state.servedProjectSections?.repos ?? state.desktopRepos,
    collapsedGroups,
    workspaceStatuses: state.view.workspaceStatuses,
    repoHostIdByRepoId: state.repoHostIdByRepoId,
    lineageStores
  })
  return {
    ...sectionsResult,
    collapsedGroups,
    projectOrderBy: projectCatalog.projectOrderBy,
    hiddenProjects: indexHiddenProjects(projectCatalog.repos, LOCAL_EXECUTION_HOST_ID),
    publishedProjects: usePublishedProjects(
      projectCatalog.repos,
      state.servedProjectSections?.projectGroups ?? projectCatalog.projectGroups,
      LOCAL_EXECUTION_HOST_ID,
      state.servedProjectSections?.retainedWindowSnapshot
    )
  }
}

const NO_SECTIONS: Section[] = []

function useFeedHostListSections({
  client,
  feed,
  displayWorktrees,
  hostContextOf,
  hostPlatform,
  repoCatalog,
  state,
  botListedIdentities,
  lastVisited,
  refreshGeneration,
  hidden = false
}: BaseListInputs): HostListSections {
  const collapsedGroups = useCollapsedGroups(state)
  const domains = feed?.kind === 'ready' ? feed.domains : null
  // The catalog installed with the rows; a desktop that predates it answers mobileRelay.projectSections.
  const served = domains?.projectCatalog ?? state.servedProjectSections
  const repos = served?.repos ?? state.desktopRepos
  const uniqueRepos = useFilterRepos(repos, displayWorktrees)
  const projectOrderBy = state.view.projectOrderBy ?? served?.projectOrderBy ?? 'manual'
  const catalog = useMemo(
    () => buildSidebarFeedCatalog(served, state.desktopRepos, state.hostProjectGroups),
    [served, state.desktopRepos, state.hostProjectGroups]
  )
  const ignoreCollapsed = collapsedGroups.size > 0 && state.search.trim().length > 0
  const view = useMemo(
    () =>
      buildHostFeedView({
        view: state.view,
        projectOrderBy,
        desktop: domains?.desktop ?? null,
        hostPlatform,
        ignoreCollapsed
      }),
    [state.view, projectOrderBy, domains, hostPlatform, ignoreCollapsed]
  )
  const {
    sections: feedSections,
    searchWithFilters,
    hasGroupedCopies,
    searchesHost
  } = useHostFeedSections({
    domains,
    catalog,
    view,
    botListedIdentities,
    searchRepos: repoCatalog.repos,
    projectVisibilityOnly: !repoCatalog.confirmed,
    liveRows: displayWorktrees,
    hostContextOf,
    repoHostIdByRepoId: state.repoHostIdByRepoId,
    search: state.search,
    lastVisited
  })
  // Before the first read, wait or retain the installed feed to avoid flashing a different list.
  const preFeed = feed?.kind === 'reopen'
  const catalogHostId = preFeed ? LOCAL_EXECUTION_HOST_ID : view.defaultHostId
  const hiddenProjects = indexHiddenProjects(catalog.repos, catalogHostId)
  const sections = useMemo(
    () =>
      preFeed
        ? buildPreFeedSections({
            rows: displayWorktrees,
            hostContextOf,
            view: state.view,
            search: state.search,
            repoHostIdByRepoId: state.repoHostIdByRepoId,
            lastVisited,
            hiddenProjects
          })
        : (feedSections ?? NO_SECTIONS),
    [
      preFeed,
      feedSections,
      hiddenProjects,
      displayWorktrees,
      hostContextOf,
      state.view,
      state.repoHostIdByRepoId,
      state.search,
      lastVisited
    ]
  )

  const iconIds = useMemo(() => [...new Set(domains?.repoIcons.values() ?? [])], [domains])
  const iconDataUrls = useHostRepoIconDataUrls(client, iconIds, refreshGeneration, !hidden)
  const repoById = useHostFeedRepoMap(repos, state.desktopRepos, domains?.repoIcons, iconDataUrls)

  return {
    sections,
    rawSections: sections,
    searchWithFilters,
    hasGroupedCopies,
    searchesHost,
    uniqueRepos,
    repoById,
    collapsedGroups,
    projectOrderBy,
    hiddenProjects,
    publishedProjects: usePublishedProjects(
      catalog.repos,
      catalog.projectGroups,
      catalogHostId,
      served?.retainedWindowSnapshot
    )
  }
}

const useBaseHostListSections = ORCA_SIDEBAR_INPUTS_IS_MAIN
  ? useFeedHostListSections
  : useLegacyHostListSections

export function useHostListSections(inputs: HostListSectionsInputs): HostListSections {
  const { bots, state } = inputs
  // A refreshed listing can keep every immutable row. Reuse the list only if
  // the objects and their order are unchanged, including live row content.
  const retainRows = useMemo(() => {
    let prior: Worktree[] | undefined
    return (rows: Worktree[]) => {
      if (
        prior !== rows &&
        (prior?.length !== rows.length || rows.some((row, i) => row !== prior?.[i]))
      ) {
        prior = rows
      }
      return prior ?? rows
    }
  }, [])
  const displayWorktrees = retainRows(inputs.displayWorktrees)
  const collapsedGroups = useCollapsedGroups(state)
  const lastVisited = useLastVisitedWorktreeOnHost(inputs.hostId)
  const lineageStores = useLineageStores(inputs)
  // Show paused holds for the search it was asked in.
  const [showPausedFor, setShowPausedFor] = useState<string | null>(null)
  const botSections = useHostBotSections({
    client: inputs.client,
    connected: inputs.connected,
    hostId: inputs.hostId,
    hostCapabilities: inputs.hostCapabilities,
    listings: bots,
    loading: inputs.botsLoading,
    discoveryFailed: inputs.botsDiscoveryFailed,
    rows: displayWorktrees,
    collapsedGroups,
    repoHostIdByRepoId: state.repoHostIdByRepoId,
    search: state.search,
    showPaused: showPausedFor === state.search,
    lastVisited,
    lineageStores,
    paused: inputs.hidden
  })
  const shownAll = useHostBotsShownAll(inputs.hostId)
  const showPausedBots = useCallback(() => setShowPausedFor(state.search), [state.search])
  // Left out before the list is planned, as the desktop's are, so counts and empty sections follow its rules.
  const botListedIdentities = useKeptByKey(
    JSON.stringify([...botSections.listedIdentities]),
    botSections.listedIdentities
  )
  const listRows = useMemo(
    () =>
      botListedIdentities.size === 0
        ? displayWorktrees
        : displayWorktrees.filter((row) =>
            isProjectListRow(row, botListedIdentities, state.repoHostIdByRepoId)
          ),
    [displayWorktrees, botListedIdentities, state.repoHostIdByRepoId]
  )
  const base = useBaseHostListSections({
    ...inputs,
    displayWorktrees: listRows,
    allHostRows: displayWorktrees,
    botListedIdentities,
    lastVisited
  })
  const canSearchFilters =
    inputs.connected &&
    !!inputs.client &&
    !inputs.hidden &&
    inputs.projectCatalogReady &&
    (inputs.feed ? inputs.feed.kind === 'ready' : state.worktreesLoaded && !state.catalogError) &&
    state.search.trim() !== '' &&
    !botSections.pausedMatches &&
    botSections.sections.length === 0 &&
    base.sections.length === 0
  // Keep disconnected servers browsable, but only promise matches the desktop can confirm.
  const domains = inputs.feed?.kind === 'ready' ? inputs.feed.domains : undefined
  const position = inputs.feed?.kind === 'ready' ? inputs.feed.position : undefined
  const servers = domains?.pairedServerHosts
  const { hosts: relayHosts, unconfirmedHostIds } = state.serverWorkspaces
  const catalog = domains?.projectCatalog ?? state.servedProjectSections
  const unconfirmedHosts = catalog?.unconfirmedHosts
  const memberships = catalog?.unconfirmedMembershipHosts
  const groupHosts = catalog?.unconfirmedGroupHosts
  const filteredMatches = useMemo(() => {
    if (!canSearchFilters) {
      return null
    }
    const unavailable = new Set<string>(servers ? undefined : unconfirmedHosts)
    // A project catalog can arrive before the first batch of server workspaces.
    const listed = new Set<string>()
    if (servers) {
      for (const [id, server] of servers) {
        if (server.freshness === 'unverifiable' || server.catalogStale) {
          unavailable.add(id)
        }
      }
    } else {
      for (const id of unconfirmedHostIds ?? []) {
        unavailable.add(id)
      }
      for (const host of relayHosts) {
        if (host.health === 'available') {
          listed.add(host.hostId)
        }
      }
    }
    // A live project can inherit a group from a disconnected copy on another server.
    const query =
      groupHosts?.length || unavailable.size > 0 ? toComposedSearchQuery(state.search.trim()) : null
    const reliesOnCachedGroup = (hostId: ExecutionHostId, repoId: string, row?: Worktree) => {
      const projects = base.publishedProjects
      if (!query || !projects) {
        return false
      }
      const folder = projectGroupIdFromRepoId(repoId)
      const repo = folder
        ? { displayName: row?.repo ?? '', projectGroupId: folder }
        : projects.repos.get(getRepoHostIdentityForParts(repoId, hostId))
      if (!repo?.projectGroupId) {
        return false
      }
      const matches = (text: string) => includesComposedSearchText(text.toLowerCase(), query)
      // A direct row match needs no group label. A folder's repo label
      // is itself the group name.
      if (
        (row && (matches(row.displayName) || matches(row.branch))) ||
        (!folder && (!row || row.repo === repo.displayName) && matches(repo.displayName))
      ) {
        return false
      }
      const groupById = (id: string) => projects.groups.find((group) => group.id === id)
      return workspaceSearchProject(repo, groupById).groups.some(({ id }) => {
        const source = normalizeExecutionHostId(groupById(id)?.executionHostId)
        return source && (unavailable.has(source) || groupHosts?.includes(source))
      })
    }
    return filteredWorkspaceMatches(
      state.view,
      base.searchWithFilters,
      inputs.repoCatalog,
      base.hiddenProjects,
      base.publishedProjects,
      base.hasGroupedCopies,
      base.searchesHost,
      (hostId, repoId, row) =>
        unavailable.has(hostId) ||
        (memberships?.includes(hostId) && !projectGroupIdFromRepoId(repoId)) ||
        reliesOnCachedGroup(hostId, repoId, row) ||
        (!servers && hostId.startsWith('runtime:') && !listed.has(hostId)),
      domains,
      state.search,
      position,
      botListedIdentities
    )
  }, [
    canSearchFilters,
    state.search,
    position,
    botListedIdentities,
    state.view,
    base.searchWithFilters,
    inputs.repoCatalog,
    base.hiddenProjects,
    base.publishedProjects,
    base.hasGroupedCopies,
    base.searchesHost,
    relayHosts,
    unconfirmedHostIds,
    unconfirmedHosts,
    memberships,
    groupHosts,
    servers,
    domains
  ])
  return useMemo(() => {
    const paused = botSections.pausedMatches
      ? { pausedBotMatches: botSections.pausedMatches, showPausedBots }
      : {}
    if (botSections.sections.length === 0) {
      return { ...base, ...paused, filteredMatches }
    }
    // Only what the list draws is capped; the full section keeps its counts and statuses.
    const drawn = drawnHostBotSections(botSections, inputs.capBots, shownAll)
    return {
      ...base,
      ...paused,
      sections: [...drawn, ...base.sections],
      rawSections: [...botSections.sections, ...base.rawSections]
    }
  }, [base, filteredMatches, botSections, showPausedBots, inputs.capBots, shownAll])
}
