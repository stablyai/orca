// Keep sidebar catalogs from answers the desktop already requests.

import {
  hostRepoCatalogSnapshotFromRepoList,
  hostCatalogGroupsFromList,
  type HostRepoCatalogSnapshot
} from '../../shared/execution-host/host-repo-catalog-snapshot'
import type { RuntimeRpcResponse } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  isUserManagedRuntimeEnvironment,
  isWslHostRuntimeEnvironment,
  type RuntimeEnvironmentSource,
  type OrcadDeploymentLink
} from '../../shared/remote-runtime/host-catalog/runtime-environments'

export type HostRepoCatalogSnapshotStore = {
  getHostRepoCatalogSnapshots(): Record<string, HostRepoCatalogSnapshot>
  setHostRepoCatalogSnapshot(environmentId: string, snapshot: HostRepoCatalogSnapshot | null): void
}

type SavedEnvironment = {
  id: string
  source?: RuntimeEnvironmentSource
  orcadDeployment?: OrcadDeploymentLink | null
}

export function createHostCatalogRecorder(store: HostRepoCatalogSnapshotStore) {
  const inFlight = new Map<string, { started: number; finished: number; saved: number }>()
  return (environment: SavedEnvironment, method: string) => {
    if (
      !isUserManagedRuntimeEnvironment(environment) ||
      (method !== 'repo.list' && method !== 'projectGroup.list')
    ) {
      return
    }
    const key = JSON.stringify([environment.id, method])
    const batch = inFlight.get(key) ?? { started: 0, finished: 0, saved: 0 }
    inFlight.set(key, batch)
    const request = ++batch.started
    return (response?: RuntimeRpcResponse<unknown>) => {
      if (++batch.finished === batch.started) {
        inFlight.delete(key)
      }
      if (
        response?.ok &&
        request > batch.saved &&
        recordHostRepoCatalogAnswer(store, environment, method, response.result)
      ) {
        batch.saved = request
      }
    }
  }
}

function recordHostRepoCatalogAnswer(
  store: HostRepoCatalogSnapshotStore,
  environment: SavedEnvironment,
  method: 'repo.list' | 'projectGroup.list',
  result: unknown
): boolean {
  if (method === 'repo.list') {
    const snapshot = hostRepoCatalogSnapshotFromRepoList(result)
    if (!snapshot) {
      return false
    }
    const previous = store.getHostRepoCatalogSnapshots()[environment.id]
    // WSL also lists ungrouped projects while the distro is stopped.
    const repos = isWslHostRuntimeEnvironment(environment)
      ? snapshot.repos
      : snapshot.repos.filter((repo) => repo.projectGroupId)
    store.setHostRepoCatalogSnapshot(environment.id, { ...previous, repos })
  } else {
    const groups = hostCatalogGroupsFromList(result)
    if (!groups) {
      return false
    }
    const previous = store.getHostRepoCatalogSnapshots()[environment.id]
    store.setHostRepoCatalogSnapshot(environment.id, { repos: previous?.repos ?? [], groups })
  }
  return true
}

/** Saved snapshots of hosts still saved; a host removed outside Settings must not list again. */
export function listHostRepoCatalogSnapshots(
  store: Pick<HostRepoCatalogSnapshotStore, 'getHostRepoCatalogSnapshots'>,
  savedEnvironments: readonly SavedEnvironment[]
): Record<string, HostRepoCatalogSnapshot> {
  const saved = store.getHostRepoCatalogSnapshots()
  const result: Record<string, HostRepoCatalogSnapshot> = {}
  for (const environment of savedEnvironments) {
    const snapshot = isUserManagedRuntimeEnvironment(environment)
      ? // Re-validated: the saved shape is the answer shape, and a damaged profile must not seed bad rows.
        hostRepoCatalogSnapshotFromRepoList(saved[environment.id])
      : null
    if (snapshot) {
      const groups = hostCatalogGroupsFromList(saved[environment.id])
      result[environment.id] = {
        ...snapshot,
        ...(groups ? { groups } : {}),
        ...(!isWslHostRuntimeEnvironment(environment) ? { sidebarOnly: true } : {})
      }
    }
  }
  return result
}

/** A stopped WSL host lists its projects from this saved answer, so a removed one must leave it too. */
export function forgetHostRepoCatalogRepo(
  store: HostRepoCatalogSnapshotStore,
  environmentId: string,
  repoId: string
): void {
  const previous = store.getHostRepoCatalogSnapshots()[environmentId]
  const snapshot = hostRepoCatalogSnapshotFromRepoList(previous)
  if (snapshot) {
    store.setHostRepoCatalogSnapshot(environmentId, {
      ...previous,
      repos: snapshot.repos.filter((repo) => repo.id !== repoId)
    })
  }
}
