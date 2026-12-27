// What each runtime host's project list, saved or live, has told this store.
import type { AppState } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { HostRepoCatalogSnapshotRepo } from '#shared/execution-host/host-repo-catalog-snapshot'

const savedRows = new WeakSet<Repo>()
const liveListHostsByStore = new WeakMap<() => AppState, Set<string>>()
const liveGroupHostsByStore = new WeakMap<() => AppState, Set<string>>()
type SavedHostCatalog = {
  /** Null marks an id two registrations share, told apart only by SSH target: neither may lend its data. */
  reposById: ReadonlyMap<string, HostRepoCatalogSnapshotRepo | null>
  projectGroups: readonly ProjectGroup[]
}
const savedCatalogsByStore = new WeakMap<() => AppState, Map<string, SavedHostCatalog>>()

export function markSavedHostCatalogRow(repo: Repo): void {
  savedRows.add(repo)
}

/** Any live answer may drop a saved row, even one requested before the seed landed. */
export function isSavedHostCatalogRow(repo: Repo): boolean {
  return savedRows.has(repo)
}

export function noteLiveRepoCatalogApplied(get: () => AppState, hostId: string): void {
  let hosts = liveListHostsByStore.get(get)
  if (!hosts) {
    hosts = new Set()
    liveListHostsByStore.set(get, hosts)
  }
  hosts.add(hostId)
}

/** A seed landing after the host's live list must not bring back what that list dropped. */
export function hasLiveRepoCatalogApplied(get: () => AppState, hostId: string): boolean {
  return liveListHostsByStore.get(get)?.has(hostId) === true
}

export function noteLiveProjectGroupCatalogApplied(get: () => AppState, hostId: string): void {
  let hosts = liveGroupHostsByStore.get(get)
  if (!hosts) {
    hosts = new Set()
    liveGroupHostsByStore.set(get, hosts)
  }
  hosts.add(hostId)
}

export function hasLiveProjectGroupCatalogApplied(get: () => AppState, hostId: string): boolean {
  return liveGroupHostsByStore.get(get)?.has(hostId) === true
}

/** The host's saved project list was seeded, even an empty one. */
export function noteSavedRepoCatalogSeeded(
  get: () => AppState,
  hostId: string,
  repos: readonly HostRepoCatalogSnapshotRepo[],
  projectGroups: readonly ProjectGroup[]
): void {
  let hosts = savedCatalogsByStore.get(get)
  if (!hosts) {
    hosts = new Map()
    savedCatalogsByStore.set(get, hosts)
  }
  const reposById = new Map<string, HostRepoCatalogSnapshotRepo | null>()
  for (const repo of repos) {
    reposById.set(repo.id, reposById.has(repo.id) ? null : repo)
  }
  hosts.set(hostId, { reposById, projectGroups })
}

export function getSavedHostCatalogRepo(
  get: () => AppState,
  hostId: string,
  repoId: string
): HostRepoCatalogSnapshotRepo | null {
  return savedCatalogsByStore.get(get)?.get(hostId)?.reposById.get(repoId) ?? null
}

export function getSavedHostCatalogProjectGroups(
  get: () => AppState,
  hostId: string
): readonly ProjectGroup[] {
  return savedCatalogsByStore.get(get)?.get(hostId)?.projectGroups ?? []
}

/** The host's project list, live or else saved, lacks this project the store has no row for. */
export function isRepoUnlistedByHost(get: () => AppState, hostId: string, repoId: string): boolean {
  if (hasLiveRepoCatalogApplied(get, hostId)) {
    return true
  }
  const savedRepos = savedCatalogsByStore.get(get)?.get(hostId)?.reposById
  return savedRepos !== undefined && !savedRepos.has(repoId)
}
