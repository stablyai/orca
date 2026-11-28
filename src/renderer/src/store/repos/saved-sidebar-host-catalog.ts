import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { HostRepoCatalogSnapshot } from '../../../../shared/execution-host/host-repo-catalog-snapshot'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type { GroupHeaderRow } from '../../../../shared/sidebar-list/row-types'
import type { Repo } from '../../../../shared/repository/repo-types'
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
  'repos' | 'projectGroups' | 'savedSidebarHostCatalogs' | 'removedRuntimeEnvironmentIds'
>
const EMPTY_GROUPS: readonly ProjectGroup[] = []
let previous: SidebarCatalogState | undefined
let projection: { repos: readonly Repo[]; projectGroups: readonly ProjectGroup[] }

/** Sidebar readers may display saved rows. Owner lookup and mutations still use only the live store. */
export function selectSidebarHostCatalog(state: SidebarCatalogState): typeof projection {
  if (
    previous &&
    previous.repos === state.repos &&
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
    projectGroups: state.projectGroups,
    savedSidebarHostCatalogs: state.savedSidebarHostCatalogs,
    removedRuntimeEnvironmentIds: state.removedRuntimeEnvironmentIds
  }
  // The sidebar's bare-ID lookups retain the last row: prefer a live twin over a saved one.
  projection = {
    repos: savedRepos.length ? [...savedRepos, ...state.repos] : state.repos,
    projectGroups: savedGroups.length ? [...savedGroups, ...groups] : groups
  }
  return projection
}
