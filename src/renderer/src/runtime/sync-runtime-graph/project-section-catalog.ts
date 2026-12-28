import {
  buildMobileProjectSectionCatalog,
  type MobileProjectSectionCatalog
} from '../../../../shared/sidebar-list/catalog/mobile-project-sections-contract'
import type { ProjectHostSetupProjection } from '../../../../shared/project/host-setup/project-host-setup-projection'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import type { AppState } from '@/store/types'
import { isHostCatalogIdentityCurrent } from '@/store/host-catalog/host-catalog-fence'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'

type CatalogSource = {
  repos: AppState['repos']
  projection: ProjectHostSetupProjection
  projectOrderBy: AppState['projectOrderBy']
  projectGroups: AppState['projectGroups']
  projectGroupCatalogByHost: AppState['projectGroupCatalogByHost']
  projectRepoCatalogByHost: AppState['projectRepoCatalogByHost']
  removedRuntimeEnvironmentIds: AppState['removedRuntimeEnvironmentIds']
  groupHosts: ExecutionHostId[]
  membershipHosts: ExecutionHostId[]
  catalog: MobileProjectSectionCatalog
}

let cachedCatalogSource: CatalogSource | null = null

function runtimeHosts(
  rows: readonly Parameters<typeof getRepoExecutionHostId>[0][]
): ExecutionHostId[] {
  return [...new Set(rows.map(getRepoExecutionHostId))].filter((id) => id.startsWith('runtime:'))
}

function unconfirmedHosts(
  state: Pick<AppState, 'removedRuntimeEnvironmentIds'>,
  hosts: readonly ExecutionHostId[],
  identities: AppState['projectGroupCatalogByHost']
): ExecutionHostId[] | undefined {
  const unconfirmed = hosts.filter((id) => {
    const identity = identities?.[id]
    return !identity || !isHostCatalogIdentityCurrent(state, identity)
  })
  return unconfirmed.length ? unconfirmed : undefined
}

function sameHosts(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  return (a?.length ?? 0) === (b?.length ?? 0) && (a ?? []).every((id, i) => b?.[i] === id)
}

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
  let source = cachedCatalogSource
  if (
    !source ||
    source.repos !== state.repos ||
    source.projection !== projection ||
    source.projectOrderBy !== state.projectOrderBy ||
    source.projectGroups !== state.projectGroups ||
    source.projectGroupCatalogByHost !== state.projectGroupCatalogByHost ||
    source.projectRepoCatalogByHost !== state.projectRepoCatalogByHost ||
    source.removedRuntimeEnvironmentIds !== state.removedRuntimeEnvironmentIds
  ) {
    const catalog = buildMobileProjectSectionCatalog(
      state.repos,
      projection,
      state.projectOrderBy,
      state.projectGroups
    )
    source = {
      repos: state.repos,
      projection,
      projectOrderBy: state.projectOrderBy,
      projectGroups: state.projectGroups,
      projectGroupCatalogByHost: state.projectGroupCatalogByHost,
      projectRepoCatalogByHost: state.projectRepoCatalogByHost,
      removedRuntimeEnvironmentIds: state.removedRuntimeEnvironmentIds,
      groupHosts: runtimeHosts(catalog.projectGroups ?? []),
      membershipHosts: runtimeHosts(catalog.repos),
      catalog
    }
  }
  // Why: SSH, connection and pairing generations live outside the store, so recheck on every read.
  const groups = unconfirmedHosts(state, source.groupHosts, state.projectGroupCatalogByHost)
  const memberships = unconfirmedHosts(
    state,
    source.membershipHosts,
    state.projectRepoCatalogByHost
  )
  const { catalog } = source
  if (
    !sameHosts(groups, catalog.unconfirmedGroupHosts) ||
    !sameHosts(memberships, catalog.unconfirmedMembershipHosts)
  ) {
    const {
      unconfirmedGroupHosts: _groups,
      unconfirmedMembershipHosts: _memberships,
      ...rest
    } = catalog
    source = {
      ...source,
      catalog: {
        ...rest,
        ...(groups && { unconfirmedGroupHosts: groups }),
        ...(memberships && { unconfirmedMembershipHosts: memberships })
      }
    }
  }
  cachedCatalogSource = source
  return source.catalog
}
