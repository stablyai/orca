import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import { filterProjectGroupsForVisibleHosts } from '../../../../src/shared/sidebar-list/hosts/host-filtering'
import type { ProjectSectionModel } from '../../../../src/shared/sidebar-list/sections/project-section-grouping'
import { getLogicalRepoOrderRankById } from '../../../../src/shared/sidebar-list/sections/project-section-order'
import type { ProjectOrderBy } from '../../../../src/shared/ui-chrome/ui-chrome-types'
import type { ServedProjectSections } from '../../../../src/shared/sidebar-list/catalog/project-section-catalog-schema'
import type { SectionRepo } from '../workspace-list/workspace-list-types'
import type { MobileFolderProjectCatalog } from '../workspace-list/workspace-row-filtering'

/** True when a served catalog carries repo-to-group membership (desktops >= #31102). */
export function hasReadableProjectGroupMembership(served: ServedProjectSections | null): boolean {
  return Boolean(
    served && (served.projectGroups || served.repos.some((repo) => repo.projectGroupId))
  )
}

export type ProjectSectionCatalog = {
  /** Catalog repos of the hosts the list shows; each without rows gets an empty section. */
  repos: readonly SectionRepo[]
  /** Complete catalog repos across all hosts before host filtering, for hidden-project and folder-filter resolution. */
  allRepos?: readonly SectionRepo[]
  /** Complete group-scoped catalog for folder project filtering; omitted when the caller carries no group catalog (e.g. Home). */
  folderProjectCatalog?: MobileFolderProjectCatalog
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
      allRepos: desktopRepos,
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
  const projectGroups = filterProjectGroupsForVisibleHosts(
    allProjectGroups,
    visibleHostIds ? new Set(visibleHostIds) : null,
    LOCAL_EXECUTION_HOST_ID
  )
  return {
    repos: shown(repos),
    allRepos: repos,
    ...(groupsReadable ? { folderProjectCatalog: { repos, projectGroups: allProjectGroups } } : {}),
    grouping: { projects: served.projects, projectHostSetups: served.setups },
    projectGroups,
    // Why: served repos come in the sidebar's header order, cross-host manual order included.
    repoOrder: getLogicalRepoOrderRankById(served.repos.map((repo) => repo.id)),
    projectOrderBy: projectOrderBy ?? served.projectOrderBy
  }
}
