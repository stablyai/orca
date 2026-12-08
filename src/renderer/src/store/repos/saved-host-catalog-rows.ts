// Rows seeded from a WSL host's saved project list, and the hosts whose live list already applied.
import type { AppState } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'

const savedRows = new WeakSet<Repo>()
const liveListHostsByStore = new WeakMap<() => AppState, Set<string>>()
const savedListHostsByStore = new WeakMap<() => AppState, Set<string>>()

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
export function noteSavedRepoCatalogSeeded(get: () => AppState, hostId: string): void {
  let hosts = savedListHostsByStore.get(get)
  if (!hosts) {
    hosts = new Set()
    savedListHostsByStore.set(get, hosts)
  }
  hosts.add(hostId)
}

/**
 * Whether the store holds the host's whole project list (live, or its saved last answer), so a
 * project missing from it is one the host does not have, not one still loading.
 */
export function hasKnownRepoCatalog(get: () => AppState, hostId: string): boolean {
  return (
    hasLiveRepoCatalogApplied(get, hostId) || savedListHostsByStore.get(get)?.has(hostId) === true
  )
}
