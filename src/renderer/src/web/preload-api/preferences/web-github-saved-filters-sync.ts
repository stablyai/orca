import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { normalizeGitHubSavedFilters } from '../../../../../shared/work-items/github-saved-filters'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'
import {
  requireActiveEnvironmentOrNull,
  webRuntimeState
} from '../../runtime/client/web-runtime-session'

type SavedFilterSettings = Pick<Partial<GlobalSettings>, 'githubSavedFilters'>

function pairingKey(environment: StoredWebRuntimeEnvironment | null): string | null {
  return environment
    ? JSON.stringify([environment.id, environment.pairingRevision ?? environment.createdAt])
    : null
}

/** True when the pairing's host has reported that it stores GitHub saved filters. */
export function hostStoresFilters(environment: StoredWebRuntimeEnvironment | null): boolean {
  const key = pairingKey(environment)
  return key !== null && webRuntimeState.githubSavedFiltersPairingKey === key
}

/** Mirrors the host list. An older host omits the field, so the browser keeps its own list. */
export function read(
  host: SavedFilterSettings,
  environment: StoredWebRuntimeEnvironment
): SavedFilterSettings {
  if (pairingKey(requireActiveEnvironmentOrNull()) !== pairingKey(environment)) {
    return {}
  }
  const supported = Array.isArray(host.githubSavedFilters)
  webRuntimeState.githubSavedFiltersPairingKey = supported ? pairingKey(environment) : null
  return supported
    ? { githubSavedFilters: normalizeGitHubSavedFilters(host.githubSavedFilters) }
    : {}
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

/** Drops the list from a reply that does not come from the host this browser mirrors now. */
export function stripForeignReply(
  reply: SavedFilterSettings,
  environment: StoredWebRuntimeEnvironment
): void {
  if (
    !hostStoresFilters(environment) ||
    pairingKey(requireActiveEnvironmentOrNull()) !== pairingKey(environment)
  ) {
    delete reply.githubSavedFilters
  }
}
