// Keep a runtime host's project list from the catalog answers the window already asks for; never ask the host itself.

import {
  hostFolderWorkspacesFromList,
  hostProjectGroupsFromList,
  hostRepoCatalogSnapshotFromRepoList,
  savedHostRepoCatalogSnapshot,
  type HostCatalogAnswerStamp,
  type HostRepoCatalogSeed,
  type HostRepoCatalogSnapshot
} from '#shared/execution-host/host-repo-catalog-snapshot'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  isWslHostRuntimeEnvironment,
  type OrcadDeploymentLink
} from '#shared/remote-runtime/host-catalog/runtime-environments'

export type HostRepoCatalogSnapshotStore = {
  getHostRepoCatalogSnapshots(): Record<string, HostRepoCatalogSnapshot>
  setHostRepoCatalogSnapshot(environmentId: string, snapshot: HostRepoCatalogSnapshot | null): void
}

type SavedEnvironment = { id: string; orcadDeployment?: OrcadDeploymentLink | null }

// An unchanged answer refreshes its stamp at most this often, so catalog polls don't each save.
const ANSWER_STAMP_REFRESH_MS = 24 * 60 * 60 * 1000

type PendingProjectGroupsAnswer = {
  projectGroups: NonNullable<HostRepoCatalogSnapshot['projectGroups']>
  projectGroupsAnswered: HostCatalogAnswerStamp
}

// Holds a host's `projectGroup.list` answer until its first `repo.list` arrives,
// without persisting a standalone group snapshot that would seed an empty repo list.
const pendingProjectGroupsByStore = new WeakMap<
  HostRepoCatalogSnapshotStore,
  Map<string, PendingProjectGroupsAnswer>
>()

function takePendingProjectGroups(
  store: HostRepoCatalogSnapshotStore,
  environmentId: string
): PendingProjectGroupsAnswer | undefined {
  const byHost = pendingProjectGroupsByStore.get(store)
  const pending = byHost?.get(environmentId)
  byHost?.delete(environmentId)
  return pending
}

function setPendingProjectGroups(
  store: HostRepoCatalogSnapshotStore,
  environmentId: string,
  answer: PendingProjectGroupsAnswer
): void {
  let byHost = pendingProjectGroupsByStore.get(store)
  if (!byHost) {
    byHost = new Map()
    pendingProjectGroupsByStore.set(store, byHost)
  }
  byHost.set(environmentId, answer)
}

/** Folder workspaces are kept for WSL hosts only: just the WSL move cleanup reads them. */
export function recordHostRepoCatalogAnswer(
  store: HostRepoCatalogSnapshotStore,
  environment: SavedEnvironment,
  method: string,
  response: RuntimeRpcResponse<unknown>,
  now: () => Date = () => new Date()
): void {
  if (
    !response.ok ||
    (method !== 'repo.list' &&
      method !== 'projectGroup.list' &&
      (method !== 'folderWorkspace.list' || !isWslHostRuntimeEnvironment(environment)))
  ) {
    return
  }
  const saved = savedHostRepoCatalogSnapshot(store.getHostRepoCatalogSnapshots()[environment.id])
  const stamp = (previous: HostCatalogAnswerStamp | undefined, sameList: boolean) => {
    const next = {
      runtimeId: response._meta.runtimeId,
      distroId: isWslHostRuntimeEnvironment(environment)
        ? (environment.orcadDeployment.distroId ?? null)
        : null,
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
      const reposAnswered = stamp(saved?.reposAnswered, same)
      const pending = takePendingProjectGroups(store, environment.id)
      const adoptedPendingGroups =
        !saved?.projectGroups &&
        pending &&
        pending.projectGroupsAnswered.runtimeId === reposAnswered.runtimeId &&
        pending.projectGroupsAnswered.distroId === reposAnswered.distroId
          ? pending
          : null
      const {
        repos: _prevRepos,
        reposIncludeHiddenAt: _prevHiddenAt,
        reposAnswered: _prevAnswered,
        ...restSaved
      } = saved ?? {}
      store.setHostRepoCatalogSnapshot(environment.id, {
        ...snapshot,
        reposIncludeHiddenAt: true,
        reposAnswered,
        ...restSaved,
        ...adoptedPendingGroups
      })
    }
    return
  }
  if (method === 'projectGroup.list') {
    // Kept beside the projects only: a group answer alone must not seed an empty project list.
    const projectGroups = hostProjectGroupsFromList(response.result)
    if (!projectGroups) {
      return
    }
    if (saved) {
      takePendingProjectGroups(store, environment.id)
      const same = JSON.stringify(saved.projectGroups) === JSON.stringify(projectGroups)
      store.setHostRepoCatalogSnapshot(environment.id, {
        ...saved,
        projectGroups,
        projectGroupsAnswered: stamp(saved.projectGroupsAnswered, same)
      })
    } else {
      setPendingProjectGroups(store, environment.id, {
        projectGroups,
        projectGroupsAnswered: stamp(undefined, false)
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

/** Saved snapshots of WSL hosts still saved; a host removed outside Settings must not list again. */
export function listHostRepoCatalogSnapshots(
  store: Pick<HostRepoCatalogSnapshotStore, 'getHostRepoCatalogSnapshots'>,
  savedEnvironments: readonly SavedEnvironment[]
): Record<string, HostRepoCatalogSnapshot> {
  return readSavedHostCatalogs(
    store,
    savedEnvironments.filter(isWslHostRuntimeEnvironment),
    savedHostRepoCatalogSnapshot
  )
}

/** Only what a window seeds from; the folder workspaces and stamps serve main's move cleanup. */
export function listHostRepoCatalogSeeds(
  store: Pick<HostRepoCatalogSnapshotStore, 'getHostRepoCatalogSnapshots'>,
  savedEnvironments: readonly SavedEnvironment[]
): Record<string, HostRepoCatalogSeed> {
  return readSavedHostCatalogs(store, savedEnvironments, (saved, environment) => {
    const seed = hostRepoCatalogSnapshotFromRepoList(saved)
    if (!seed) {
      return null
    }
    const projectGroups = hostProjectGroupsFromList(saved)
    return {
      ...seed,
      ...(projectGroups ? { projectGroups } : {}),
      ...(!isWslHostRuntimeEnvironment(environment) ? { openWorkspacesOnly: true as const } : {})
    }
  })
}

function readSavedHostCatalogs<Catalog>(
  store: Pick<HostRepoCatalogSnapshotStore, 'getHostRepoCatalogSnapshots'>,
  savedEnvironments: readonly SavedEnvironment[],
  read: (saved: unknown, environment: SavedEnvironment) => Catalog | null
): Record<string, Catalog> {
  const saved = store.getHostRepoCatalogSnapshots()
  const result: Record<string, Catalog> = {}
  for (const environment of savedEnvironments) {
    // Re-validated: the saved shape is the answer shape, and a damaged profile must not seed bad rows.
    const snapshot = read(saved[environment.id], environment)
    if (snapshot) {
      result[environment.id] = snapshot
    }
  }
  return result
}

/** An unreached host's projects come from this saved answer, so a removed one must leave it too. */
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
  const pendingByHost = pendingProjectGroupsByStore.get(store)
  const pending = pendingByHost?.get(environmentId)
  if (pending && pending.projectGroupsAnswered.distroId !== distroId) {
    pendingByHost?.delete(environmentId)
  }
  const snapshot = savedHostRepoCatalogSnapshot(store.getHostRepoCatalogSnapshots()[environmentId])
  // An unstamped list (an older build's) proves nothing. Folder workspaces never stay without projects.
  if (snapshot?.reposAnswered?.distroId !== distroId) {
    store.setHostRepoCatalogSnapshot(environmentId, null)
  } else {
    const keepGroups = snapshot.projectGroupsAnswered?.distroId === distroId
    const keepFolders = snapshot.folderWorkspacesAnswered?.distroId === distroId
    if (!keepGroups || !keepFolders) {
      store.setHostRepoCatalogSnapshot(environmentId, {
        repos: snapshot.repos,
        ...(snapshot.reposIncludeHiddenAt ? { reposIncludeHiddenAt: true as const } : {}),
        reposAnswered: snapshot.reposAnswered,
        ...(keepGroups && snapshot.projectGroups
          ? {
              projectGroups: snapshot.projectGroups,
              projectGroupsAnswered: snapshot.projectGroupsAnswered
            }
          : {}),
        ...(keepFolders && snapshot.folderWorkspaces
          ? {
              folderWorkspaces: snapshot.folderWorkspaces,
              folderWorkspacesAnswered: snapshot.folderWorkspacesAnswered
            }
          : {})
      })
    }
  }
}
