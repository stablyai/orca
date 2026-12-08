import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { HostRepoCatalogSnapshot } from '../../../../shared/execution-host/host-repo-catalog-snapshot'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type { GroupHeaderRow } from '../../../../shared/sidebar-list/row-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '../../../../shared/repository/repo-host-identity'
import {
  applyManualRepoOrder,
  normalizeManualRepoOrder
} from '../../../../shared/repository/manual-repo-order'
import type { SidebarRepoOrder } from '../../../../shared/sidebar-list/sections/project-section-order'
import { adoptFromEndpoint } from '../host-catalog/endpoint-catalog-adoption'
import type { AppState } from '../types'
import { getRepoRowIdentity } from './repo-host-identity'

type SavedSidebarHostCatalog = {
  /** Null means a live list answered, even if empty or before the desktop seed arrived. */
  repos?: readonly Repo[] | null
  groups?: readonly ProjectGroup[] | null
}
export type SavedSidebarHostCatalogs = Readonly<Record<string, SavedSidebarHostCatalog>>

const displayOnlyRows = new WeakSet<Repo | NonNullable<GroupHeaderRow['projectGroup']>>()

function displayOnly<T extends Repo | ProjectGroup>(row: T): T {
  displayOnlyRows.add(row)
  return row
}

export function isSavedSidebarRow(row: Repo | GroupHeaderRow['projectGroup']): boolean {
  return row !== undefined && displayOnlyRows.has(row)
}

export function seedSidebarHostCatalogs(
  state: Pick<AppState, 'removedRuntimeEnvironmentIds' | 'savedSidebarHostCatalogs'>,
  snapshots: Record<string, HostRepoCatalogSnapshot>
): SavedSidebarHostCatalogs {
  const result = { ...state.savedSidebarHostCatalogs }
  for (const [environmentId, snapshot] of Object.entries(snapshots)) {
    if (state.removedRuntimeEnvironmentIds.has(environmentId)) {
      continue
    }
    const target = { kind: 'environment', environmentId } as const
    const current = result[environmentId]
    result[environmentId] = {
      repos:
        current?.repos === null
          ? null
          : snapshot.sidebarOnly
            ? snapshot.repos.map((row) =>
                displayOnly(adoptFromEndpoint(target, { kind: 'repo', row }))
              )
            : [],
      groups:
        current?.groups === null
          ? null
          : snapshot.groups?.map((row) =>
              displayOnly(adoptFromEndpoint(target, { kind: 'projectGroup', row }))
            )
    }
  }
  return result
}

export function retireSavedSidebarHostCatalog(
  state: Pick<AppState, 'savedSidebarHostCatalogs'>,
  hostId: string,
  kind: keyof SavedSidebarHostCatalog
): Pick<AppState, 'savedSidebarHostCatalogs'> | undefined {
  const host = parseExecutionHostId(hostId)
  if (host?.kind !== 'runtime') {
    return
  }
  const current = state.savedSidebarHostCatalogs?.[host.environmentId]
  if (current?.[kind] === null) {
    return
  }
  return {
    savedSidebarHostCatalogs: {
      ...state.savedSidebarHostCatalogs,
      [host.environmentId]: { ...current, [kind]: null }
    }
  }
}

type SidebarCatalogState = Pick<
  AppState,
  | 'repos'
  | 'manualRepoOrder'
  | 'projectGroups'
  | 'savedSidebarHostCatalogs'
  | 'removedRuntimeEnvironmentIds'
>
const EMPTY_GROUPS: readonly ProjectGroup[] = []
let previous: SidebarCatalogState | undefined
type SidebarHostCatalog = SidebarRepoOrder<Repo> & { projectGroups: readonly ProjectGroup[] }
let projection: SidebarHostCatalog

/** Sidebar readers may display saved rows. Owner lookup and mutations still use only the live store. */
export function selectSidebarHostCatalog(state: SidebarCatalogState): typeof projection {
  if (
    previous &&
    previous.repos === state.repos &&
    previous.manualRepoOrder === state.manualRepoOrder &&
    previous.projectGroups === state.projectGroups &&
    previous.savedSidebarHostCatalogs === state.savedSidebarHostCatalogs &&
    previous.removedRuntimeEnvironmentIds === state.removedRuntimeEnvironmentIds
  ) {
    return projection
  }
  const groups = state.projectGroups ?? EMPTY_GROUPS
  const savedRepos: Repo[] = []
  const savedGroups: ProjectGroup[] = []
  const repoIds = new Set(state.repos.map(getRepoRowIdentity))
  const groupIds = new Set(
    groups.map((group) => JSON.stringify([getRepoExecutionHostId(group), group.id]))
  )
  for (const [environmentId, catalog] of Object.entries(state.savedSidebarHostCatalogs ?? {})) {
    if (state.removedRuntimeEnvironmentIds?.has(environmentId)) {
      continue
    }
    for (const repo of catalog.repos ?? []) {
      const id = getRepoRowIdentity(repo)
      if (!repoIds.has(id)) {
        repoIds.add(id)
        savedRepos.push(repo)
      }
    }
    for (const group of catalog.groups ?? []) {
      const id = JSON.stringify([toRuntimeExecutionHostId(environmentId), group.id])
      if (!groupIds.has(id)) {
        groupIds.add(id)
        savedGroups.push(group)
      }
    }
  }
  previous = {
    repos: state.repos,
    manualRepoOrder: state.manualRepoOrder,
    projectGroups: state.projectGroups,
    savedSidebarHostCatalogs: state.savedSidebarHostCatalogs,
    removedRuntimeEnvironmentIds: state.removedRuntimeEnvironmentIds
  }
  projection = {
    ...(savedRepos.length
      ? mergeSidebarRepos(state.repos, savedRepos, state.manualRepoOrder)
      : { repos: state.repos }),
    projectGroups: savedGroups.length ? [...savedGroups, ...groups] : groups
  }
  return projection
}

function mergeSidebarRepos(
  live: readonly Repo[],
  saved: readonly Repo[],
  manualOrder: SidebarCatalogState['manualRepoOrder']
): SidebarRepoOrder<Repo> {
  const ordered = applyManualRepoOrder([...live, ...saved], manualOrder)
  const liveIds = new Set(live.map((repo) => repo.id))
  const savedTwins = new Set(saved.filter((repo) => liveIds.has(repo.id)))
  if (!savedTwins.size) {
    return { repos: ordered }
  }
  const twinsById = Map.groupBy(
    ordered.filter((repo) => savedTwins.has(repo)),
    (repo) => repo.id
  )
  const merged: Repo[] = []
  for (const repo of ordered) {
    if (savedTwins.has(repo)) {
      continue
    }
    // A project's first row sets its rank and its last supplies metadata.
    const twins = twinsById.get(repo.id)
    if (twins) {
      merged.push(...twins)
      twinsById.delete(repo.id)
    }
    merged.push(repo)
  }
  const twinHosts = new Set([...savedTwins].map(getRepoExecutionHostId))
  const registrations = new Set(ordered.map(getRepoHostIdentity))
  const scopedManualOrder = normalizeManualRepoOrder(manualOrder).filter(
    ({ hostId, repoId }) =>
      twinHosts.has(hostId) && registrations.has(getRepoHostIdentityForParts(repoId, hostId))
  )
  return { repos: merged, scopedManualOrder }
}
