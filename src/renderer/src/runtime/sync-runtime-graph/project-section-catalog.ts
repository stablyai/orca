import {
  buildMobileProjectSectionCatalog,
  type MobileProjectSectionCatalog
} from '../../../../shared/sidebar-list/catalog/mobile-project-sections-contract'
import type { ProjectHostSetupProjection } from '../../../../shared/project/host-setup/project-host-setup-projection'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import { selectSidebarHostCatalog } from '@/store/repos/saved-sidebar-host-catalog'
import type { AppState } from '@/store/types'

type CatalogSource = {
  repos: AppState['repos']
  projection: ProjectHostSetupProjection
  projectOrderBy: AppState['projectOrderBy']
  projectGroups: AppState['projectGroups']
  scopedManualOrder: MobileProjectSectionCatalog['scopedManualOrder']
  catalog: MobileProjectSectionCatalog
}

let cachedCatalogSource: CatalogSource | null = null

/** What the sidebar groups Project headers by: state.repos in its order, the selector's projection and project groups. */
export function getProjectSectionCatalogFromState(
  state: Pick<
    AppState,
    | 'repos'
    | 'manualRepoOrder'
    | 'projects'
    | 'projectHostSetups'
    | 'projectOrderBy'
    | 'projectGroups'
    | 'savedSidebarHostCatalogs'
    | 'removedRuntimeEnvironmentIds'
  >
): MobileProjectSectionCatalog | null {
  // Why: graph publication must not fail on a store slice that holds no repo catalog.
  if (!Array.isArray(state.repos)) {
    return null
  }
  const { repos, projectGroups, scopedManualOrder } = selectSidebarHostCatalog(state)
  const projection = getProjectHostSetupProjectionFromState(state)
  const cached = cachedCatalogSource
  if (
    cached &&
    cached.repos === repos &&
    cached.projection === projection &&
    cached.projectOrderBy === state.projectOrderBy &&
    cached.projectGroups === projectGroups &&
    cached.scopedManualOrder === scopedManualOrder
  ) {
    return cached.catalog
  }
  const catalog = buildMobileProjectSectionCatalog(
    repos,
    projection,
    state.projectOrderBy,
    projectGroups,
    scopedManualOrder
  )
  cachedCatalogSource = {
    repos,
    projection,
    projectOrderBy: state.projectOrderBy,
    projectGroups,
    scopedManualOrder,
    catalog
  }
  return catalog
}
