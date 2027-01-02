import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import {
  filterProjectGroupsForVisibleHosts,
  getProjectGroupExecutionHostIdForRows
} from '#shared/sidebar-list/hosts/host-filtering'
import type { MobileRelayHost } from '#shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { isRelayedHostPairingRefused } from '../execution-hosts/server-host-health'
import type { ProjectSectionModel } from '#shared/sidebar-list/sections/project-section-grouping'
import { getLogicalRepoOrderRankById } from '#shared/sidebar-list/sections/project-section-order'
import type { ProjectOrderBy } from '#shared/ui-chrome/ui-chrome-types'
import type { ServedProjectSections } from '#shared/sidebar-list/catalog/project-section-catalog-schema'
import type { SectionRepo } from '../workspace-list/workspace-list-types'

export type ProjectSectionCatalog = {
  /** Catalog repos of the hosts the list shows; each without rows gets an empty section. */
  repos: readonly SectionRepo[]
  /** Null until the desktop's catalog answers; rows then group by repo, as the desktop's would. */
  grouping: ProjectSectionModel | null
  /** The desktop's project groups on the shown hosts; projects nest under them as in its sidebar. */
  projectGroups: readonly ProjectGroup[]
  /** Manual header rank; undefined keeps first-row order. */
  repoOrder: ReadonlyMap<string, number> | undefined
  projectOrderBy: ProjectOrderBy
  /** Servers whose rows list under the phone's own pairing; a project only they carry opens no empty section. */
  unlistedHostIds?: readonly string[]
}

export const NO_PROJECT_SECTION_CATALOG: ProjectSectionCatalog = {
  repos: [],
  grouping: null,
  projectGroups: [],
  repoOrder: undefined,
  projectOrderBy: 'manual'
}

// Use served all-host project grouping; older desktops fall back to repo grouping.
// Only visible hosts’ repos open empty sections, and only their project groups list.
// Groups nest only a served catalog's repos, the only ones that name their group.
export function buildProjectSectionCatalog(
  served: ServedProjectSections | null,
  desktopRepos: readonly SectionRepo[],
  /** The host's own groups (projectGroup.list), for a desktop whose catalog carries none. */
  hostProjectGroups: readonly ProjectGroup[],
  visibleHostIds: readonly ExecutionHostId[] | null,
  projectOrderBy: ProjectOrderBy | null
): ProjectSectionCatalog {
  const shown = (repos: readonly SectionRepo[]) =>
    visibleHostIds
      ? repos.filter((repo) => visibleHostIds.includes(getRepoExecutionHostId(repo)))
      : repos
  if (!served) {
    return {
      ...NO_PROJECT_SECTION_CATALOG,
      repos: shown(desktopRepos),
      projectOrderBy: projectOrderBy ?? NO_PROJECT_SECTION_CATALOG.projectOrderBy
    }
  }
  // Why: the host's own repo.list icon is the drawable one: the snapshot withholds uploads, and an
  // https icon arrives there inlined.
  const iconKey = (repo: SectionRepo) => `${getRepoExecutionHostId(repo)}|${repo.id}`
  const iconByKey = new Map(desktopRepos.map((repo) => [iconKey(repo), repo.repoIcon]))
  const repos = served.repos.map((repo) => {
    const icon = iconByKey.get(iconKey(repo))
    return icon ? { ...repo, repoIcon: icon } : repo
  })
  // Why: desktops older than #31102 serve no group membership, so their groups would list empty.
  const groupsReadable = served.projectGroups || served.repos.some((repo) => repo.projectGroupId)
  const projectGroups = filterProjectGroupsForVisibleHosts(
    (groupsReadable && (served.projectGroups ?? hostProjectGroups)) || [],
    visibleHostIds ? new Set(visibleHostIds) : null,
    LOCAL_EXECUTION_HOST_ID
  )
  return {
    repos: shown(repos),
    grouping: { projects: served.projects, projectHostSetups: served.setups },
    projectGroups,
    // Why: served repos come in the sidebar's header order, cross-host manual order included.
    repoOrder: getLogicalRepoOrderRankById(served.repos.map((repo) => repo.id)),
    projectOrderBy: projectOrderBy ?? served.projectOrderBy
  }
}

/**
 * Retain previously served repos, project groups, and setups for relayed servers that the desktop
 * still lists as offline (`relay !== 'ready'`, not pairing-refused) when a fresh desktop catalog
 * omits them (for example after a desktop restart while the paired server is unreachable). Online,
 * removed, and pairing-refused servers always defer to the fresh reply.
 */
export function retainOfflineRelayedProjectSections(
  fresh: ServedProjectSections | null,
  previous: ServedProjectSections | null | undefined,
  relayedHosts: readonly MobileRelayHost[] | null
): ServedProjectSections | null {
  if (!fresh || !previous || !relayedHosts?.length) {
    return fresh
  }
  const offlineHostIds = new Set<ExecutionHostId>(
    relayedHosts
      .filter((host) => host.relay !== 'ready' && !isRelayedHostPairingRefused(host))
      .map((host) => host.hostId)
  )
  if (offlineHostIds.size === 0) {
    return fresh
  }

  const repoKey = (repo: Pick<SectionRepo, 'id' | 'connectionId' | 'executionHostId'>) =>
    `${getRepoExecutionHostId(repo)}|${repo.id}`
  const freshRepoKeys = new Set(fresh.repos.map(repoKey))
  const retainedRepos = previous.repos.filter(
    (repo) => offlineHostIds.has(getRepoExecutionHostId(repo)) && !freshRepoKeys.has(repoKey(repo))
  )

  const groupKey = (group: Pick<ProjectGroup, 'id' | 'connectionId' | 'executionHostId'>) =>
    `${getProjectGroupExecutionHostIdForRows(group, LOCAL_EXECUTION_HOST_ID)}|${group.id}`
  const freshGroupKeys = new Set((fresh.projectGroups ?? []).map(groupKey))
  const retainedGroups = (previous.projectGroups ?? []).filter(
    (group) =>
      offlineHostIds.has(getProjectGroupExecutionHostIdForRows(group, LOCAL_EXECUTION_HOST_ID)) &&
      !freshGroupKeys.has(groupKey(group))
  )

  const setupKey = (setup: ServedProjectSections['setups'][number]) => `${setup.hostId}|${setup.id}`
  const freshSetupKeys = new Set(fresh.setups.map(setupKey))
  const retainedSetups = previous.setups.filter(
    (setup) => offlineHostIds.has(setup.hostId) && !freshSetupKeys.has(setupKey(setup))
  )

  if (retainedRepos.length === 0 && retainedGroups.length === 0 && retainedSetups.length === 0) {
    return fresh
  }

  const freshProjectIds = new Set(fresh.projects.map((project) => project.id))
  const retainedProjectIds = new Set(retainedSetups.map((setup) => setup.projectId))
  const retainedProjects = previous.projects.filter(
    (project) => retainedProjectIds.has(project.id) && !freshProjectIds.has(project.id)
  )

  return {
    ...fresh,
    repos: retainedRepos.length ? [...fresh.repos, ...retainedRepos] : fresh.repos,
    setups: retainedSetups.length ? [...fresh.setups, ...retainedSetups] : fresh.setups,
    projects: retainedProjects.length ? [...fresh.projects, ...retainedProjects] : fresh.projects,
    ...(fresh.projectGroups !== undefined || retainedGroups.length > 0
      ? { projectGroups: [...(fresh.projectGroups ?? []), ...retainedGroups] }
      : {})
  }
}
