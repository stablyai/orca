// Seed what unreached hosts last listed: a stopped WSL host's rows, and which projects a paired server lacks.
import type { AppStoreGet, AppStoreSet } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { HostRepoCatalogSeed } from '../../../../shared/execution-host/host-repo-catalog-snapshot'
import {
  applyRepoOrderPreservingCurrentRef,
  captureBaseRepoOrderIdentities,
  restoreBaseRepoOrder
} from './repo-base-order'
import { adoptFromEndpoint } from '../host-catalog/endpoint-catalog-adoption'
import { getRepoRowIdentity } from './repo-host-identity'
import { isRemovedRuntimeHostId } from '../host-catalog/removed-runtime-host-rows'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  hasLiveRepoCatalogApplied,
  markSavedHostCatalogRow,
  noteSavedRepoCatalogSeeded
} from './saved-host-catalog-rows'

/** Adds saved rows the store lacks; the host's next live list replaces them like any other row. */
export function withHostCatalogSnapshotRepos(
  repos: readonly Repo[],
  snapshots: Readonly<Record<string, HostRepoCatalogSeed>>,
  removedEnvironmentIds: ReadonlySet<string>,
  hasLiveList: (hostId: string) => boolean = () => false
): readonly Repo[] {
  const present = new Set(repos.map(getRepoRowIdentity))
  const added: Repo[] = []
  for (const [environmentId, snapshot] of Object.entries(snapshots)) {
    const hostId = toRuntimeExecutionHostId(environmentId)
    if (
      snapshot.openWorkspacesOnly ||
      isRemovedRuntimeHostId(hostId, removedEnvironmentIds) ||
      hasLiveList(hostId)
    ) {
      continue
    }
    const target = { kind: 'environment' as const, environmentId }
    for (const row of snapshot.repos) {
      const repo = adoptFromEndpoint(target, { kind: 'repo', row })
      const identity = getRepoRowIdentity(repo)
      if (!present.has(identity)) {
        present.add(identity)
        markSavedHostCatalogRow(repo)
        added.push(repo)
      }
    }
  }
  return added.length > 0 ? [...repos, ...added] : repos
}

/** Run before any live host catalog request, so that answer can drop a project deleted on the host. */
export async function seedReposFromHostCatalogSnapshots(
  set: AppStoreSet,
  get: AppStoreGet
): Promise<void> {
  const list = window.api?.repos?.listHostCatalogSnapshots
  if (typeof list !== 'function') {
    return
  }
  let snapshots: Record<string, HostRepoCatalogSeed>
  try {
    snapshots = await list()
  } catch (error) {
    // Without the saved list a stopped host shows only its open workspaces, as before.
    console.warn('[repos] Could not read saved host project lists:', error)
    return
  }
  set((s) => {
    for (const [environmentId, snapshot] of Object.entries(snapshots)) {
      const hostId = toRuntimeExecutionHostId(environmentId)
      if (!isRemovedRuntimeHostId(hostId, s.removedRuntimeEnvironmentIds)) {
        const target = { kind: 'environment' as const, environmentId }
        // No folder path until the host answers: the sidebar stats it there, which can wake a stopped one.
        const projectGroups = (snapshot.projectGroups ?? []).map((group) =>
          adoptFromEndpoint(target, { kind: 'projectGroup', row: { ...group, parentPath: null } })
        )
        noteSavedRepoCatalogSeeded(get, hostId, snapshot.repos, projectGroups)
      }
    }
    const baseRepos = restoreBaseRepoOrder(s.repos, s.baseRepoOrderIdentities)
    const repos = withHostCatalogSnapshotRepos(
      baseRepos,
      snapshots,
      s.removedRuntimeEnvironmentIds,
      (hostId) => hasLiveRepoCatalogApplied(get, hostId)
    )
    return repos === baseRepos
      ? s
      : {
          repos: applyRepoOrderPreservingCurrentRef(
            repos,
            s.repos,
            s.manualRepoOrder,
            s.canonicalProjectOrder
          ),
          baseRepoOrderIdentities: captureBaseRepoOrderIdentities(repos)
        }
  })
}
