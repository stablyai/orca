import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import { filterProjectGroupsForVisibleHosts } from '../../../../src/shared/sidebar-list/hosts/host-filtering'
import { getLogicalRepoOrderRankById } from '../../../../src/shared/sidebar-list/sections/project-section-order'
import type { ProjectOrderBy } from '../../../../src/shared/ui-chrome/ui-chrome-types'
import type { ServedProjectSections } from '../../../../src/shared/sidebar-list/catalog/project-section-catalog-schema'
import {
  NO_PROJECT_SECTION_CATALOG,
  type ProjectSectionCatalog
} from '../workspace-list/workspace-list-sections'
import type { SectionRepo } from '../workspace-list/workspace-list-types'

/** True when a served catalog carries repo-to-group membership (desktops >= #31102). */
export function hasReadableProjectGroupMembership(served: ServedProjectSections | null): boolean {
  return Boolean(
    served && (served.projectGroups || served.repos.some((repo) => repo.projectGroupId))
  )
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
  const groupsReadable = hasReadableProjectGroupMembership(served)
  const allProjectGroups = (groupsReadable && (served.projectGroups ?? hostProjectGroups)) || []
  const visible = visibleHostIds ? new Set(visibleHostIds) : null
  const projectGroups = filterProjectGroupsForVisibleHosts(
    allProjectGroups,
    visible,
    LOCAL_EXECUTION_HOST_ID
  )
  return {
    repos: shown(repos),
    folderProjectCatalog: groupsReadable
      ? { repos, projectGroups: allProjectGroups, visibleHostIds: visible }
      : undefined,
    grouping: { projects: served.projects, projectHostSetups: served.setups },
    projectGroups,
    // Why: served repos come in the sidebar's header order, cross-host manual order included.
    repoOrder: getLogicalRepoOrderRankById(served.repos.map((repo) => repo.id)),
    projectOrderBy: projectOrderBy ?? served.projectOrderBy
  }
}
