import { useCallback, useMemo, useState } from 'react'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../src/shared/sidebar-list/feed/sidebar-inputs-switch'
import { buildSidebarFeedRows } from '../../../../src/shared/sidebar-list/feed/sidebar-feed-rows'
import type { ProjectOrderBy } from '../../../../src/shared/ui-chrome/ui-chrome-types'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useHostProjectCatalog } from './use-host-project-catalog'
import { useWorkspaceSections } from '../../worktree/use-workspace-sections'
import {
  buildFilterRepos,
  type WorkspaceSectionRepo
} from '../../worktree/repositories/workspace-filter-repos'
import type { ProjectSectionModel } from '../../../../src/shared/sidebar-list/sections/project-section-grouping'
import type {
  Section,
  SectionRepo,
  Worktree
} from '../../worktree/workspace-list/workspace-list-types'
import type { WorktreeHostContextOf } from '../../worktree/row-presentation/worktree-host-context-labels'
import type { MobileLineageStores } from '../../worktree/agent-lineage/mobile-workspace-lineage'
import { useLastVisitedWorktreeOnHost } from '../../worktree/navigation/use-last-visited-worktree-on-host'
import { rowFiltersForView } from '../../worktree/workspace-list/workspace-view-settings'
import { buildSidebarFeedCatalog } from '../../../../src/shared/sidebar-list/catalog/sidebar-feed-catalog'
import { buildHostFeedView, useHostFeedRepoMap } from '../sidebar-feed/host-sidebar-feed-inputs'
import {
  buildHostFeedSections,
  buildPreFeedSections
} from '../sidebar-feed/host-sidebar-feed-sections'
import { useSearchHiddenRows } from '../sidebar-feed/host-feed-search-hidden-rows'
import { useHostRepoIconDataUrls } from '../catalog/use-host-repo-icon-data-urls'
import type { HostSidebarFeed } from '../sidebar-feed/use-host-sidebar-feed'
import type { HostScreenState } from '../use-host-screen-state'
import { isProjectListRow, type HostBotListing } from '../../bots/host-bot-sections'
import { useHostBotSections } from '../../bots/use-host-bot-sections'
import { useHostBotsShownAll } from '../../bots/host-bots-shown-all-store'
import { drawnHostBotSections } from '../../bots/host-bots-cap'
import type { LastVisitedWorktreeOnHost } from '../../worktree/row-presentation/host-list-highlight'
import { indexHiddenProjects } from '../../../../src/shared/project/catalog/hidden-projects'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

export type HostListSectionsInputs = {
  client: RpcClient | null
  connected: boolean
  hostId: string | undefined
  /** Null in a build that lists without the feed. */
  feed: HostSidebarFeed | null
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
  botsLive: boolean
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

type HostListSections = {
  sections: Section[]
  rawSections: Section[]
  uniqueRepos: WorkspaceSectionRepo[]
  hiddenProjects: ReturnType<typeof indexHiddenProjects>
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

function useFilterRepos(
  catalogRepos: readonly SectionRepo[],
  displayWorktrees: Worktree[],
  grouping?: ProjectSectionModel
): WorkspaceSectionRepo[] {
  const t = useMobileTranslation()
  return useMemo(
    () => buildFilterRepos(catalogRepos, displayWorktrees, t, grouping),
    [catalogRepos, displayWorktrees, t, grouping]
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

function useLegacyHostListSections({
  displayWorktrees,
  allHostRows,
  hostContextOf,
  hostInstallationId,
  state
}: BaseListInputs): HostListSections {
  const projectCatalog = useHostProjectCatalog(state)
  const collapsedGroups = useCollapsedGroups(state)
  const rowFilters = useMemo(() => rowFiltersForView(state.view), [state.view])
  const lineageStores = useLineageStores({ hostInstallationId, state })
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
    hiddenProjects: indexHiddenProjects(projectCatalog.repos, LOCAL_EXECUTION_HOST_ID)
  }
}

const NO_SECTIONS: Section[] = []

function useFeedHostListSections({
  client,
  feed,
  displayWorktrees,
  hostContextOf,
  hostPlatform,
  state,
  botListedIdentities,
  lastVisited,
  refreshGeneration,
  hidden = false
}: BaseListInputs): HostListSections {
  const t = useMobileTranslation()
  const collapsedGroups = useCollapsedGroups(state)
  const domains = feed?.kind === 'ready' ? feed.domains : null
  // The catalog installed with the rows; a desktop that predates it answers mobileRelay.projectSections.
  const served = domains?.projectCatalog ?? state.servedProjectSections
  const projectOrderBy = state.view.projectOrderBy ?? served?.projectOrderBy ?? 'manual'
  const catalog = useMemo(
    () => buildSidebarFeedCatalog(served, state.desktopRepos, state.hostProjectGroups),
    [served, state.desktopRepos, state.hostProjectGroups]
  )
  const isSearching = state.search.trim().length > 0
  const catalogRepos = served?.repos ?? state.desktopRepos
  // Filter rows follow the list's own project grouping, so one row selects every host copy.
  const uniqueRepos = useFilterRepos(catalogRepos, displayWorktrees, catalog.projectGrouping)
  const view = useMemo(
    () =>
      buildHostFeedView({
        view: state.view,
        projectOrderBy,
        desktop: domains?.desktop ?? null,
        hostPlatform,
        ignoreCollapsed: isSearching
      }),
    [state.view, projectOrderBy, domains, hostPlatform, isSearching]
  )
  const searchForced = useSearchHiddenRows(displayWorktrees, state, catalog, botListedIdentities)
  const built = useMemo(
    // The phone keeps nesting by an older server's edges without instance ids, as it always has.
    () =>
      domains
        ? buildSidebarFeedRows(domains, catalog, view, {
            acceptLegacyLineage: true,
            botListedWorktreeIdentities: botListedIdentities,
            forcedVisibleWorktreeIdentities: searchForced
          })
        : null,
    [domains, catalog, view, botListedIdentities, searchForced]
  )
  // Fall back only after an unreadable feed; before the first read, wait or retain the installed feed to avoid flashing a different list shape.
  const preFeed = feed?.kind === 'reopen'
  const catalogHostId = preFeed ? LOCAL_EXECUTION_HOST_ID : view.defaultHostId
  const hiddenProjects = indexHiddenProjects(catalog.repos, catalogHostId)
  const sections = useMemo(
    () =>
      built
        ? buildHostFeedSections({
            rows: built.sectionRows,
            lastVisited,
            liveRows: displayWorktrees,
            hostContextOf,
            repoHostIdByRepoId: state.repoHostIdByRepoId,
            search: state.search,
            filterHiddenIdentities: built.filterHiddenIdentities,
            projectGroups: catalog.projectGroups,
            repos: catalog.repos,
            t
          })
        : preFeed
          ? buildPreFeedSections({
              rows: displayWorktrees,
              hostContextOf,
              view: state.view,
              search: state.search,
              repoHostIdByRepoId: state.repoHostIdByRepoId,
              lastVisited,
              hiddenProjects
            })
          : NO_SECTIONS,
    [
      built,
      preFeed,
      catalog.projectGroups,
      catalog.repos,
      hiddenProjects,
      displayWorktrees,
      hostContextOf,
      state.view,
      state.repoHostIdByRepoId,
      state.search,
      lastVisited,
      t
    ]
  )

  const iconIds = useMemo(() => [...new Set(domains?.repoIcons.values() ?? [])], [domains])
  const iconDataUrls = useHostRepoIconDataUrls(client, iconIds, refreshGeneration, !hidden)
  const repoById = useHostFeedRepoMap(
    served?.repos ?? state.desktopRepos,
    state.desktopRepos,
    domains?.repoIcons,
    iconDataUrls
  )

  return useMemo(
    () => ({
      sections,
      rawSections: sections,
      uniqueRepos,
      repoById,
      collapsedGroups,
      projectOrderBy,
      hiddenProjects
    }),
    [sections, uniqueRepos, repoById, collapsedGroups, projectOrderBy, hiddenProjects]
  )
}

const useBaseHostListSections = ORCA_SIDEBAR_INPUTS_IS_MAIN
  ? useFeedHostListSections
  : useLegacyHostListSections

export function useHostListSections(inputs: HostListSectionsInputs): HostListSections {
  const { bots, displayWorktrees, state } = inputs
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
    listingsLive: inputs.botsLive,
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
  const { search } = state
  const showPausedBots = useCallback(() => setShowPausedFor(search), [search])
  // Left out before the list is planned, as the desktop's are, so counts and empty sections follow its rules.
  const listRows = useMemo(
    () =>
      botSections.listedIdentities.size === 0
        ? displayWorktrees
        : displayWorktrees.filter((row) =>
            isProjectListRow(row, botSections.listedIdentities, state.repoHostIdByRepoId)
          ),
    [displayWorktrees, botSections, state.repoHostIdByRepoId]
  )
  const base = useBaseHostListSections({
    ...inputs,
    displayWorktrees: listRows,
    allHostRows: displayWorktrees,
    botListedIdentities: botSections.listedIdentities,
    lastVisited
  })
  return useMemo(() => {
    const paused = botSections.pausedMatches
      ? { pausedBotMatches: botSections.pausedMatches, showPausedBots }
      : {}
    if (botSections.sections.length === 0) {
      return { ...base, ...paused }
    }
    // Only what the list draws is capped; the full section keeps its counts and statuses.
    const drawn = drawnHostBotSections(botSections, inputs.capBots, shownAll)
    return {
      ...base,
      ...paused,
      sections: [...drawn, ...base.sections],
      rawSections: [...botSections.sections, ...base.rawSections]
    }
  }, [base, botSections, showPausedBots, inputs.capBots, shownAll])
}
