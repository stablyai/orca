// Keep a WSL host's project list from the catalog answers the window already asks for; never ask the host itself.

import {
  hostFolderWorkspacesFromList,
  hostRepoCatalogSnapshotFromRepoList,
  savedHostRepoCatalogSnapshot,
  type HostCatalogAnswerStamp,
  type HostRepoCatalogSeed,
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

// An unchanged answer refreshes its stamp at most this often, so catalog polls don't each save.
const ANSWER_STAMP_REFRESH_MS = 24 * 60 * 60 * 1000

/** Paired servers and recipe VMs are out of scope: only a WSL host is routinely stopped while saved. */
export function recordHostRepoCatalogAnswer(
  store: HostRepoCatalogSnapshotStore,
  environment: SavedEnvironment,
  method: string,
  response: RuntimeRpcResponse<unknown>,
  now: () => Date = () => new Date()
): void {
  if (
    (method !== 'repo.list' && method !== 'folderWorkspace.list') ||
    !response.ok ||
    !isWslHostRuntimeEnvironment(environment)
  ) {
    return
  }
  const saved = savedHostRepoCatalogSnapshot(store.getHostRepoCatalogSnapshots()[environment.id])
  const stamp = (previous: HostCatalogAnswerStamp | undefined, sameList: boolean) => {
    const next = {
      runtimeId: response._meta.runtimeId,
      distroId: environment.orcadDeployment.distroId ?? null,
      at: now().toISOString()
    }
    const fresh =
      previous &&
      sameList &&
      previous.runtimeId === next.runtimeId &&
      previous.distroId === next.distroId &&
      Date.parse(next.at) - Date.parse(previous.at) < ANSWER_STAMP_REFRESH_MS
    return fresh ? previous : next
  }
  if (method === 'repo.list') {
    const snapshot = hostRepoCatalogSnapshotFromRepoList(response.result)
    if (snapshot) {
      const same = JSON.stringify(saved?.repos) === JSON.stringify(snapshot.repos)
      store.setHostRepoCatalogSnapshot(environment.id, {
        ...saved,
        ...snapshot,
        reposAnswered: stamp(saved?.reposAnswered, same)
      })
    }
    return
  }
  // Kept beside the projects only: a folder answer alone must not seed an empty project list.
  const folderWorkspaces = hostFolderWorkspacesFromList(response.result)
  if (saved && folderWorkspaces) {
    const same = JSON.stringify(saved.folderWorkspaces) === JSON.stringify(folderWorkspaces)
    store.setHostRepoCatalogSnapshot(environment.id, {
      ...saved,
      folderWorkspaces,
      folderWorkspacesAnswered: stamp(saved.folderWorkspacesAnswered, same)
    })
  }
}

/** Saved snapshots of hosts still saved; a host removed outside Settings must not list again. */
export function listHostRepoCatalogSnapshots(
  store: Pick<HostRepoCatalogSnapshotStore, 'getHostRepoCatalogSnapshots'>,
  savedEnvironments: readonly SavedEnvironment[]
): Record<string, HostRepoCatalogSnapshot> {
  return readSavedWslHostCatalogs(store, savedEnvironments, savedHostRepoCatalogSnapshot)
}

/** Only what a window seeds from; the folder workspaces and stamps serve main's move cleanup. */
export function listHostRepoCatalogSeeds(
  store: Pick<HostRepoCatalogSnapshotStore, 'getHostRepoCatalogSnapshots'>,
  savedEnvironments: readonly SavedEnvironment[]
): Record<string, HostRepoCatalogSeed> {
  return readSavedWslHostCatalogs(store, savedEnvironments, hostRepoCatalogSnapshotFromRepoList)
}

function readSavedWslHostCatalogs<Catalog>(
  store: Pick<HostRepoCatalogSnapshotStore, 'getHostRepoCatalogSnapshots'>,
  savedEnvironments: readonly SavedEnvironment[],
  read: (saved: unknown) => Catalog | null
): Record<string, Catalog> {
  const saved = store.getHostRepoCatalogSnapshots()
  const result: Record<string, Catalog> = {}
  for (const environment of savedEnvironments) {
    const snapshot = isWslHostRuntimeEnvironment(environment)
      ? // Re-validated: the saved shape is the answer shape, and a damaged profile must not seed bad rows.
        read(saved[environment.id])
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

/** A replaced distro was accepted: keeps only the lists the distro registered as `distroId` answered. */
export function forgetOtherDistrosHostRepoCatalog(
  store: HostRepoCatalogSnapshotStore,
  environmentId: string,
  distroId: string
): void {
  const snapshot = savedHostRepoCatalogSnapshot(store.getHostRepoCatalogSnapshots()[environmentId])
  // An unstamped list (an older build's) proves nothing. Folder workspaces never stay without projects.
  if (snapshot?.reposAnswered?.distroId !== distroId) {
    store.setHostRepoCatalogSnapshot(environmentId, null)
  } else if (snapshot.folderWorkspacesAnswered?.distroId !== distroId) {
    const { repos, reposAnswered } = snapshot
    store.setHostRepoCatalogSnapshot(environmentId, { repos, reposAnswered })
  }
}
