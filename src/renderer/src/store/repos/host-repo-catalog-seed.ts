// Seed what unreached hosts last listed: a stopped WSL host's rows, and which projects a paired server lacks.
import type { AppStoreGet, AppStoreSet } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { HostRepoCatalogSeed } from '../../../../shared/execution-host/host-repo-catalog-snapshot'
import { applyManualRepoOrder } from '../../../../shared/repository/manual-repo-order'
import { adoptFromEndpoint } from '../host-catalog/endpoint-catalog-adoption'
import { getRepoRowIdentity } from './repo-host-identity'
import { isRemovedRuntimeHostId } from '../host-catalog/removed-runtime-host-rows'
import {
  getRepoExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  hasLiveProjectGroupCatalogApplied,
  hasLiveRepoCatalogApplied,
  markSavedHostCatalogRow,
  noteSavedProjectGroupsSeeded,
  noteSavedRepoCatalogSeeded
} from './saved-host-catalog-rows'

function getProjectGroupIdentity(group: ProjectGroup): string {
  return JSON.stringify([getRepoExecutionHostId(group), group.id])
}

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

/** Adds saved project groups for full-catalog (WSL) hosts; live lists replace them on connect. */
export function withHostCatalogSnapshotProjectGroups(
  projectGroups: readonly ProjectGroup[],
  snapshots: Readonly<Record<string, HostRepoCatalogSeed>>,
  removedEnvironmentIds: ReadonlySet<string>,
  hasLiveGroups: (hostId: string) => boolean = () => false
): readonly ProjectGroup[] {
  const present = new Set(projectGroups.map(getProjectGroupIdentity))
  const added: ProjectGroup[] = []
  for (const [environmentId, snapshot] of Object.entries(snapshots)) {
    const hostId = toRuntimeExecutionHostId(environmentId)
    if (
      snapshot.openWorkspacesOnly ||
      !snapshot.projectGroups?.length ||
      isRemovedRuntimeHostId(hostId, removedEnvironmentIds) ||
      hasLiveGroups(hostId)
    ) {
      continue
    }
    const target = { kind: 'environment' as const, environmentId }
    for (const row of snapshot.projectGroups) {
      const group = adoptFromEndpoint(target, { kind: 'projectGroup', row })
      const identity = getProjectGroupIdentity(group)
      if (!present.has(identity)) {
        present.add(identity)
        added.push(group)
      }
    }
  }
  return added.length > 0 ? [...projectGroups, ...added] : projectGroups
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
        noteSavedRepoCatalogSeeded(get, hostId, snapshot.repos)
        if (snapshot.projectGroups) {
          const target = { kind: 'environment' as const, environmentId }
          noteSavedProjectGroupsSeeded(
            get,
            hostId,
            snapshot.projectGroups.map((row) =>
              adoptFromEndpoint(target, { kind: 'projectGroup', row })
            )
          )
        }
      }
    }
    const repos = withHostCatalogSnapshotRepos(
      s.repos,
      snapshots,
      s.removedRuntimeEnvironmentIds,
      (hostId) => hasLiveRepoCatalogApplied(get, hostId)
    )
    const projectGroups = withHostCatalogSnapshotProjectGroups(
      s.projectGroups,
      snapshots,
      s.removedRuntimeEnvironmentIds,
      (hostId) => hasLiveProjectGroupCatalogApplied(get, hostId)
    )
    if (repos === s.repos && projectGroups === s.projectGroups) {
      return s
    }
    return {
      ...(repos === s.repos ? {} : { repos: applyManualRepoOrder(repos, s.manualRepoOrder) }),
      ...(projectGroups === s.projectGroups ? {} : { projectGroups })
    }
  })
}
