import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import {
  savedWorkspaceCatalog,
  WORKTREE_METADATA_DOMAINS
} from '../../../persistence/profile-save-domains'

// Besides the catalog domains, the listed catalog reads worktree metadata, bots, and workspace settings.
const LISTED_DOMAINS: ReadonlySet<string> = new Set([
  ...WORKTREE_METADATA_DOMAINS,
  'settings',
  'bots',
  'botsNewerAgents',
  'botsOverLimits',
  'botOfferDrafts'
])
const counters = new WeakMap<RuntimeStore, { value: number }>()

/**
 * Bumped by every saved write that can change what Orca lists, so an unchanged value proves the
 * catalog fingerprint unchanged without rebuilding it. Null when the store can't report its writes.
 */
export function listedCatalogRevision(store: RuntimeStore): number | null {
  if (typeof store.onStateWritten !== 'function') {
    return null
  }
  const known = counters.get(store)
  if (known) {
    return known.value
  }
  const counter = { value: 0 }
  store.onStateWritten((domains) => {
    if (savedWorkspaceCatalog(domains) || domains!.some((domain) => LISTED_DOMAINS.has(domain))) {
      counter.value++
    }
  })
  counters.set(store, counter)
  return counter.value
}
