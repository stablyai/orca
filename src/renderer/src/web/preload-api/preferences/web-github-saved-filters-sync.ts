import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { normalizeGitHubSavedFilters } from '../../../../../shared/work-items/github-saved-filters'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'
import {
  requireActiveEnvironmentOrNull,
  webRuntimeState
} from '../../runtime/client/web-runtime-session'

type SavedFilterSettings = Pick<Partial<GlobalSettings>, 'githubSavedFilters'>

let settledWrites = 0

/** Take this before a request, so its reply cannot undo a write that settled in the meantime. */
export function writeCount(): number {
  return settledWrites
}

function pairingKey(environment: StoredWebRuntimeEnvironment | null): string | null {
  return environment
    ? JSON.stringify([environment.id, environment.pairingRevision ?? environment.createdAt])
    : null
}

function hostStateFor(
  environment: StoredWebRuntimeEnvironment | null
): typeof webRuntimeState.githubSavedFiltersHost {
  const host = webRuntimeState.githubSavedFiltersHost
  return host && host.pairingKey === pairingKey(environment) ? host : null
}

/** True when the pairing's host has reported that it stores GitHub saved filters. */
export function hostStoresFilters(environment: StoredWebRuntimeEnvironment | null): boolean {
  return Boolean(hostStateFor(environment)?.filters)
}

/** Refuses a save before the host has answered, because its list would replace the saved one. */
export function assertStorable(
  updates: SavedFilterSettings,
  environment: StoredWebRuntimeEnvironment | null
): void {
  if (updates.githubSavedFilters && environment && !hostStateFor(environment)) {
    throw new Error('GitHub filters are not loaded from the paired host yet. Try again.')
  }
}

/** Shows the host list in place of the browser's own list, only while its pairing is active. */
export function project(
  settings: GlobalSettings,
  environment: StoredWebRuntimeEnvironment | null
): GlobalSettings {
  const filters = hostStateFor(environment)?.filters
  return filters ? { ...settings, githubSavedFilters: filters } : settings
}

/** Keeps the host list in memory. An older host omits the field, so the browser list stays in use. */
export function read(
  host: SavedFilterSettings,
  environment: StoredWebRuntimeEnvironment,
  writesAtRequest: number
): void {
  const key = pairingKey(environment)
  if (
    key === null ||
    pairingKey(requireActiveEnvironmentOrNull()) !== key ||
    writesAtRequest !== settledWrites
  ) {
    return
  }
  webRuntimeState.githubSavedFiltersHost = {
    pairingKey: key,
    filters: Array.isArray(host.githubSavedFilters)
      ? normalizeGitHubSavedFilters(host.githubSavedFilters)
      : null
  }
}

/** Older hosts reject unknown setting keys, so send the list only to a host that reported it. */
export function updates(
  patch: SavedFilterSettings,
  environment: StoredWebRuntimeEnvironment
): SavedFilterSettings {
  return Array.isArray(patch.githubSavedFilters) && hostStoresFilters(environment)
    ? { githubSavedFilters: normalizeGitHubSavedFilters(patch.githubSavedFilters) }
    : {}
}

/** Takes the list out of an update reply, so browser storage keeps only the browser's own list. */
export function settleReply(
  reply: SavedFilterSettings,
  environment: StoredWebRuntimeEnvironment,
  sent: SavedFilterSettings
): void {
  if (sent.githubSavedFilters && Array.isArray(reply.githubSavedFilters)) {
    settledWrites += 1
    read(reply, environment, settledWrites)
  }
  delete reply.githubSavedFilters
}
