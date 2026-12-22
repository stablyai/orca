import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import {
  EXPIRING_AGENT_MODEL_LISTING_TTL_MS,
  relistsOldModelsOnPickerOpen
} from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { seedAccountList } from './agent-model-catalog-account-list'
import type { AgentModelCatalogListModels } from './agent-model-catalog-lister'
import type { AgentModelCatalogServiceDeps } from './agent-model-catalog-service-contract'
import type { AgentModelCatalogBinding } from './agent-model-catalog-snapshot'

type Attempt = { at: number; running?: Promise<void> }

const PICKER_REFRESH_LIMIT_MS = 2 * 60_000

/** Re-lists an old but verified catalog for an opened picker. It stays outside the store's listings,
 *  so no other reader sees, waits on or loses anything unless a complete new list lands. */
export function createAgentModelCatalogPickerRefresh(
  deps: AgentModelCatalogServiceDeps,
  lifetime: AbortSignal,
  tasks: Set<Promise<unknown>>
) {
  const { store } = deps
  const attempts = new Map<string, Attempt>()
  // Its own slot: a hung refresh must not take one a waiting read needs.
  const slot = new PrioritySemaphore(1)
  const recent = (at: number): boolean => {
    const age = store.now() - at
    return age >= 0 && age < EXPIRING_AGENT_MODEL_LISTING_TTL_MS
  }
  const refresh = async (
    bound: AgentModelCatalogBinding,
    listModels: AgentModelCatalogListModels,
    current: () => boolean
  ): Promise<void> => {
    const { agent, fingerprint } = bound
    const ended = AbortSignal.any([lifetime, store.retirements.signal(agent)])
    const release = await slot.acquire(0, ended)
    const limit = new AbortController()
    const timer = setTimeout(() => limit.abort(), PICKER_REFRESH_LIMIT_MS)
    const signal = AbortSignal.any([ended, limit.signal])
    try {
      const listing = listModels(undefined, { current: () => !signal.aborted && current(), signal })
      tasks.add(listing)
      void listing.finally(() => tasks.delete(listing)).catch(() => {})
      const success = await waitForPromiseWithSignal(listing, signal)
      if (
        current() &&
        success.complete === true &&
        success.accountKnown !== false &&
        !success.unavailable
      ) {
        store.recordSuccess(fingerprint, agent, success, 'discovery')
        seedAccountList(deps, bound, agent)
      }
    } finally {
      clearTimeout(timer)
      release()
    }
  }

  /** Starts or joins the refresh; undefined when none is due. A list is tried once per 15 minutes. */
  return (bound: AgentModelCatalogBinding | undefined): Promise<void> | undefined => {
    if (!bound?.lister || !relistsOldModelsOnPickerOpen(bound.agent)) {
      return undefined
    }
    const { fingerprint, lister } = bound
    const entry = store.observation(fingerprint)
    // Changed inputs, a failure or an ordinary listing follow the store's own rules instead.
    const current = (): boolean =>
      entry !== null &&
      store.observation(fingerprint) === entry &&
      store.verified(entry) &&
      !store.isListing(fingerprint)
    if (!entry?.discovered || recent(entry.discovered.at) || !current()) {
      return undefined
    }
    for (const [key, attempt] of attempts) {
      if (!attempt.running && !recent(attempt.at)) {
        attempts.delete(key)
      }
    }
    let attempt = attempts.get(fingerprint)
    if (!attempt) {
      const started: Attempt = { at: store.now() }
      started.running = refresh(bound, lister, current)
        .catch(() => {})
        .finally(() => delete started.running)
      attempts.set(fingerprint, started)
      attempt = started
    }
    return attempt.running
  }
}
