import {
  buildMobileProjectSectionCatalog,
  type MobileProjectSectionCatalog
} from '../../../../shared/sidebar-list/catalog/mobile-project-sections-contract'
import type { ProjectHostSetupProjection } from '../../../../shared/project/host-setup/project-host-setup-projection'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import type { AppState } from '@/store/types'
import { isHostCatalogIdentityCurrent } from '@/store/host-catalog/host-catalog-fence'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'

type CatalogSource = {
  repos: AppState['repos']
  projection: ProjectHostSetupProjection
  projectOrderBy: AppState['projectOrderBy']
  projectGroups: AppState['projectGroups']
  projectGroupCatalogByHost: AppState['projectGroupCatalogByHost']
  projectRepoCatalogByHost: AppState['projectRepoCatalogByHost']
  removedRuntimeEnvironmentIds: AppState['removedRuntimeEnvironmentIds']
  catalog: MobileProjectSectionCatalog
}

let cachedCatalogSource: CatalogSource | null = null

/** What the sidebar groups Project headers by: state.repos in its order, the selector's projection and project groups. */
export function getProjectSectionCatalogFromState(
  state: Pick<
    AppState,
    | 'repos'
    | 'projects'
    | 'projectHostSetups'
    | 'projectOrderBy'
    | 'projectGroups'
    | 'projectGroupCatalogByHost'
    | 'projectRepoCatalogByHost'
    | 'removedRuntimeEnvironmentIds'
  >
): MobileProjectSectionCatalog | null {
  // Why: graph publication must not fail on a store slice that holds no repo catalog.
  if (!Array.isArray(state.repos)) {
    return null
  }
  const projection = getProjectHostSetupProjectionFromState(state)
  const cached = cachedCatalogSource
  if (
    cached &&
    cached.repos === state.repos &&
    cached.projection === projection &&
    cached.projectOrderBy === state.projectOrderBy &&
    cached.projectGroups === state.projectGroups &&
    cached.projectGroupCatalogByHost === state.projectGroupCatalogByHost &&
    cached.projectRepoCatalogByHost === state.projectRepoCatalogByHost &&
    cached.removedRuntimeEnvironmentIds === state.removedRuntimeEnvironmentIds
  ) {
    return cached.catalog
  }
  const catalog = buildMobileProjectSectionCatalog(
    state.repos,
    projection,
    state.projectOrderBy,
    state.projectGroups
  )
  const hosts = new Set(catalog.projectGroups?.map(getRepoExecutionHostId))
  const unconfirmed = [...hosts].filter((id) => {
    if (!id.startsWith('runtime:')) {
      return false
    }
    const identity = state.projectGroupCatalogByHost?.[id]
    return !identity || !isHostCatalogIdentityCurrent(state, identity)
  })
  if (unconfirmed.length) {
    catalog.unconfirmedGroupHosts = unconfirmed
  }
  const memberships = [...new Set(catalog.repos.map(getRepoExecutionHostId))].filter((id) => {
    const identity = state.projectRepoCatalogByHost?.[id]
    return (
      id.startsWith('runtime:') && (!identity || !isHostCatalogIdentityCurrent(state, identity))
    )
  })
  if (memberships.length) {
    catalog.unconfirmedMembershipHosts = memberships
  }
  cachedCatalogSource = {
    repos: state.repos,
    projection,
    projectOrderBy: state.projectOrderBy,
    projectGroups: state.projectGroups,
    projectGroupCatalogByHost: state.projectGroupCatalogByHost,
    projectRepoCatalogByHost: state.projectRepoCatalogByHost,
    removedRuntimeEnvironmentIds: state.removedRuntimeEnvironmentIds,
    catalog
  }
  return catalog
}
