import { translate } from '@/i18n/i18n'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { normalizeGitHubSavedFilters } from '../../../../../shared/work-items/github-saved-filters'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'
import {
  requireActiveEnvironmentOrNull,
  webRuntimeState
} from '../../runtime/client/web-runtime-session'

type SavedFilterSettings = Pick<Partial<GlobalSettings>, 'githubSavedFilters'>

let filterRevision = 0
/** The revision whose answer the shown list came from. */
let appliedRevision = 0

/** Take this before a request, so its reply cannot undo a refresh or write that settled in the meantime. */
export function revision(): number {
  return filterRevision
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
    throw new Error(
      translate(
        'github.savedFilters.hostNotLoaded',
        'GitHub filters are not loaded from the paired host yet. Try again.'
      )
    )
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
  revisionAtRequest: number
): void {
  const key = pairingKey(environment)
  if (
    key === null ||
    pairingKey(requireActiveEnvironmentOrNull()) !== key ||
    revisionAtRequest !== filterRevision
  ) {
    return
  }
  appliedRevision = revisionAtRequest
  webRuntimeState.githubSavedFiltersHost = {
    pairingKey: key,
    filters: Array.isArray(host.githubSavedFilters)
      ? normalizeGitHubSavedFilters(host.githubSavedFilters)
      : null
  }
}

export async function refresh(environmentId: string): Promise<SavedFilterSettings | null> {
  const environment = requireActiveEnvironmentOrNull()
  if (!environment || environment.id !== environmentId) {
    return null
  }
  const before = ++filterRevision
  const result = await callRuntimeResult<{ settings: SavedFilterSettings }>(
    'settings.get',
    undefined,
    15_000
  )
  if (
    before !== revision() ||
    pairingKey(environment) !== pairingKey(requireActiveEnvironmentOrNull())
  ) {
    return null
  }
  read(result.settings, environment, before)
  const filters = hostStateFor(environment)?.filters
  return filters ? { githubSavedFilters: filters } : null
}

/** Older hosts reject unknown setting keys, so send the list only to a host that reported it. */
export function updates(
  patch: SavedFilterSettings,
  environment: StoredWebRuntimeEnvironment
): SavedFilterSettings & { expectedGitHubSavedFilters?: GlobalSettings['githubSavedFilters'] } {
  return Array.isArray(patch.githubSavedFilters) && hostStoresFilters(environment)
    ? {
        githubSavedFilters: normalizeGitHubSavedFilters(patch.githubSavedFilters),
        expectedGitHubSavedFilters: hostStateFor(environment)?.filters ?? []
      }
    : {}
}

/** Call right before sending a write, and give the result its reply. */
export function startWrite(
  environment: StoredWebRuntimeEnvironment,
  sent: SavedFilterSettings
): (reply: SavedFilterSettings) => Promise<void> {
  const revisionAtWrite = filterRevision
  return (reply) => settleReply(reply, environment, sent, revisionAtWrite)
}

/** Takes the list out of an update reply, so browser storage keeps only the browser's own list. */
async function settleReply(
  reply: SavedFilterSettings,
  environment: StoredWebRuntimeEnvironment,
  sent: SavedFilterSettings,
  revisionAtWrite: number
): Promise<void> {
  const filters = reply.githubSavedFilters
  delete reply.githubSavedFilters
  // Why the pairing check: a reply from a host that is no longer active must not cancel the active host's read.
  if (
    !sent.githubSavedFilters ||
    !Array.isArray(filters) ||
    pairingKey(environment) !== pairingKey(requireActiveEnvironmentOrNull())
  ) {
    return
  }
  if (appliedRevision > revisionAtWrite) {
    // A list that arrived after the write was sent can be newer than this reply, so ask the host.
    const shown = JSON.stringify(hostStateFor(environment)?.filters)
    if (shown !== JSON.stringify(normalizeGitHubSavedFilters(filters))) {
      await refresh(environment.id).catch(() => null)
    }
    return
  }
  // A refresh still on its way started after the write, so it must stay able to replace this reply.
  const refreshPending = filterRevision !== revisionAtWrite
  read(
    { githubSavedFilters: filters },
    environment,
    refreshPending ? filterRevision : ++filterRevision
  )
}
