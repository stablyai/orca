// Keep a WSL host's project list from the catalog answers the window already asks for; never ask the host itself.

import {
  hostFolderWorkspacesFromList,
  hostRepoCatalogSnapshotFromRepoList,
  savedHostRepoCatalogSnapshot,
  type HostRepoCatalogSnapshot
} from '../../shared/execution-host/host-repo-catalog-snapshot'
import type { RuntimeRpcResponse } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  isWslHostRuntimeEnvironment,
  type OrcadDeploymentLink
} from '../../shared/remote-runtime/host-catalog/runtime-environments'

export type HostRepoCatalogSnapshotStore = {
  getHostRepoCatalogSnapshots(): Record<string, HostRepoCatalogSnapshot>
  setHostRepoCatalogSnapshot(environmentId: string, snapshot: HostRepoCatalogSnapshot | null): void
}

type SavedEnvironment = { id: string; orcadDeployment?: OrcadDeploymentLink | null }

/** Paired servers and recipe VMs are out of scope: only a WSL host is routinely stopped while saved. */
export function recordHostRepoCatalogAnswer(
  store: HostRepoCatalogSnapshotStore,
  environment: SavedEnvironment,
  method: string,
  response: RuntimeRpcResponse<unknown>
): void {
  if (!response.ok || !isWslHostRuntimeEnvironment(environment)) {
    return
  }
  const saved = savedHostRepoCatalogSnapshot(store.getHostRepoCatalogSnapshots()[environment.id])
  if (method === 'repo.list') {
    const snapshot = hostRepoCatalogSnapshotFromRepoList(response.result)
    if (snapshot) {
      const { folderWorkspaces } = saved ?? {}
      store.setHostRepoCatalogSnapshot(
        environment.id,
        folderWorkspaces ? { ...snapshot, folderWorkspaces } : snapshot
      )
    }
    return
  }
  // Kept beside the projects only: a folder answer alone must not seed an empty project list.
  const folderWorkspaces =
    method === 'folderWorkspace.list' ? hostFolderWorkspacesFromList(response.result) : null
  if (saved && folderWorkspaces) {
    store.setHostRepoCatalogSnapshot(environment.id, { ...saved, folderWorkspaces })
  }
}

/** Saved snapshots of hosts still saved; a host removed outside Settings must not list again. */
export function listHostRepoCatalogSnapshots(
  store: Pick<HostRepoCatalogSnapshotStore, 'getHostRepoCatalogSnapshots'>,
  savedEnvironments: readonly SavedEnvironment[]
): Record<string, HostRepoCatalogSnapshot> {
  const saved = store.getHostRepoCatalogSnapshots()
  const result: Record<string, HostRepoCatalogSnapshot> = {}
  for (const environment of savedEnvironments) {
    const snapshot = isWslHostRuntimeEnvironment(environment)
      ? // Re-validated: the saved shape is the answer shape, and a damaged profile must not seed bad rows.
        savedHostRepoCatalogSnapshot(saved[environment.id])
      : null
    if (snapshot) {
      result[environment.id] = snapshot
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
  const snapshot = savedHostRepoCatalogSnapshot(store.getHostRepoCatalogSnapshots()[environmentId])
  if (snapshot) {
    store.setHostRepoCatalogSnapshot(environmentId, {
      ...snapshot,
      repos: snapshot.repos.filter((repo) => repo.id !== repoId)
    })
  }
}
