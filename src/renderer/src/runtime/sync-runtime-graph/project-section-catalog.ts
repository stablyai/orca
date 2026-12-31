import {
  buildMobileProjectSectionCatalog,
  type MobileProjectSectionCatalog
} from '../../../../shared/sidebar-list/catalog/mobile-project-sections-contract'
import {
  isProjectsHiddenHost,
  projectsHiddenHostsRevision,
  userManagedRepos
} from '#shared/project/catalog/hidden-projects'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { ProjectHostSetupProjection } from '../../../../shared/project/host-setup/project-host-setup-projection'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import type { AppState } from '@/store/types'

type CatalogSource = {
  repos: AppState['repos']
  projection: ProjectHostSetupProjection
  projectOrderBy: AppState['projectOrderBy']
  projectGroups: AppState['projectGroups']
  hiddenHostsRevision: number
  catalog: MobileProjectSectionCatalog
}

let cachedCatalogSource: CatalogSource | null = null

/** What the sidebar groups Project headers by: its repos in order, their projection and project groups, without a shared bot host's. */
export function getProjectSectionCatalogFromState(
  state: Pick<
    AppState,
    'repos' | 'projects' | 'projectHostSetups' | 'projectOrderBy' | 'projectGroups'
  >
): MobileProjectSectionCatalog | null {
  // Why: graph publication must not fail on a store slice that holds no repo catalog.
  if (!Array.isArray(state.repos)) {
    return null
  }
  const projection = getProjectHostSetupProjectionFromState(state)
  const hiddenHostsRevision = projectsHiddenHostsRevision()
  const cached = cachedCatalogSource
  if (
    cached &&
    cached.repos === state.repos &&
    cached.projection === projection &&
    cached.projectOrderBy === state.projectOrderBy &&
    cached.projectGroups === state.projectGroups &&
    cached.hiddenHostsRevision === hiddenHostsRevision
  ) {
    return cached.catalog
  }
  const catalog = buildMobileProjectSectionCatalog(
    userManagedRepos(state.repos),
    {
      ...projection,
      setups: projection.setups.filter((setup) => !isProjectsHiddenHost(setup.hostId))
    },
    state.projectOrderBy,
    state.projectGroups.filter((group) => !isProjectsHiddenHost(getRepoExecutionHostId(group)))
  )
  cachedCatalogSource = {
    repos: state.repos,
    projection,
    projectOrderBy: state.projectOrderBy,
    projectGroups: state.projectGroups,
    hiddenHostsRevision,
    catalog
  }
  return catalog
}
