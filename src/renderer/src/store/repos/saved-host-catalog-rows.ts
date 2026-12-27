// What each runtime host's project list, saved or live, has told this store.
import type { AppState } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'

const savedRows = new WeakSet<Repo>()
const liveListHostsByStore = new WeakMap<() => AppState, Set<string>>()
const savedRepoIdsByStore = new WeakMap<() => AppState, Map<string, ReadonlySet<string>>>()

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

/** The host's saved project list was seeded, even an empty one. */
export function noteSavedRepoCatalogSeeded(
  get: () => AppState,
  hostId: string,
  repoIds: readonly string[]
): void {
  let hosts = savedRepoIdsByStore.get(get)
  if (!hosts) {
    hosts = new Map()
    savedRepoIdsByStore.set(get, hosts)
  }
  hosts.set(hostId, new Set(repoIds))
}

/** The host's project list, live or else saved, lacks this project the store has no row for. */
export function isRepoUnlistedByHost(get: () => AppState, hostId: string, repoId: string): boolean {
  if (hasLiveRepoCatalogApplied(get, hostId)) {
    return true
  }
  const savedRepoIds = savedRepoIdsByStore.get(get)?.get(hostId)
  return savedRepoIds !== undefined && !savedRepoIds.has(repoId)
}
