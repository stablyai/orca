import { confirmedObservationEntry, withObservationFrom } from './agent-model-catalog-observation'
import {
  isPersistedAgentModelCatalogEntryFresh,
  withAgentModelCatalogVerification
} from './agent-model-catalog-hydration'
import {
  EXPIRING_AGENT_MODEL_LISTING_TTL_MS,
  expiresAgentModelListing,
  independentAgentModelCatalog
} from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { seenAgentModelRows, seenRowsTiebreak, withSeenRows } from './agent-model-catalog-seen-rows'
import type { AgentModelCatalogFailures } from './agent-model-catalog-failures'
import type { AgentModelCatalogPersistence } from './agent-model-catalog-persistence'
import type { createAgentModelEffortDiscovery } from './agent-model-catalog-effort-discovery'
import {
  agentModelCatalogEntryWithSuccess,
  agentModelCatalogListingKey,
  entryWithConfiguredDefault,
  type AgentModelCatalogConfiguredChoice,
  type AgentModelCatalogEntry,
  type AgentModelCatalogSuccess,
  type AgentModelCatalogSource
} from './agent-model-catalog-entry'

function agentModelListingExpired(entry: AgentModelCatalogEntry, now: number): boolean {
  if (!expiresAgentModelListing(entry.agent) || !entry.discovered) {
    return false
  }
  const age = now - (entry.verifiedAt ?? entry.discovered.at)
  return age < 0 || age >= EXPIRING_AGENT_MODEL_LISTING_TTL_MS
}

export function agentModelCatalogEntryIsStale(
  entry: AgentModelCatalogEntry,
  due: boolean,
  now: number
): boolean {
  return (
    due ||
    !entry.discovered ||
    now >= (entry.seen?.relistAfter ?? Infinity) ||
    agentModelListingExpired(entry, now)
  )
}

export function evictAgentModelCatalogEntries(
  entries: Map<string, AgentModelCatalogEntry>,
  dueEntries: Set<string>,
  partialAttempts: Map<string, { agent: string; at: number }>,
  cap: number,
  retiredObservations: Set<string>
): boolean {
  const before = entries.size
  for (const key of entries.keys()) {
    if (entries.size <= cap) {
      break
    }
    entries.delete(key)
    dueEntries.delete(key)
    partialAttempts.delete(key)
    retiredObservations.delete(key)
  }
  return entries.size < before
}

export function retireAgentModelCatalogObservations(
  entries: ReadonlyMap<string, AgentModelCatalogEntry>,
  dueEntries: Set<string>,
  retiredObservations: Set<string>,
  partialAttempts: Map<string, { agent: string; at: number }>,
  agent: string
): void {
  for (const entry of entries.values()) {
    if (entry.agent === agent) {
      dueEntries.add(entry.fingerprint)
      retiredObservations.add(entry.fingerprint)
    }
  }
  for (const [key, attempt] of partialAttempts) {
    if (attempt.agent === agent) {
      partialAttempts.delete(key)
    }
  }
}

export function agentModelCatalogLaunchAgents(
  revisions: ReadonlyMap<string, number>,
  entries: ReadonlyMap<string, AgentModelCatalogEntry>
): Set<string> {
  return new Set([...revisions.keys(), ...[...entries.values()].map((entry) => entry.agent)])
}

export function createAgentModelCatalogEntryFactory(
  entries: ReadonlyMap<string, AgentModelCatalogEntry>,
  retiredObservations: ReadonlySet<string>,
  now: () => number
) {
  return (
    fingerprint: string,
    agent: string,
    success: AgentModelCatalogSuccess,
    source: AgentModelCatalogSource,
    accountKnown = true
  ) => {
    const previous = retiredObservations.has(fingerprint) ? undefined : entries.get(fingerprint)
    // A later write is newer even within one millisecond, so an equally long probe replaces a chat's.
    const clock = now()
    const at = Math.max(clock, seenRowsTiebreak(agent, previous))
    return withSeenRows(
      agentModelCatalogEntryWithSuccess(
        previous,
        { agent, fingerprint },
        success,
        source,
        at,
        accountKnown
      ),
      // The retry is 5 minutes of the clock, whatever order the listings were stamped in.
      seenAgentModelRows(agent, previous?.seen, success.models, source, clock)
    )
  }
}

function writeAgentModelCatalogSuccess(
  state: {
    entries: Map<string, AgentModelCatalogEntry>
    retiredObservations: Set<string>
    dueEntries: Set<string>
    failures: AgentModelCatalogFailures
    efforts: ReturnType<typeof createAgentModelEffortDiscovery>
    now: () => number
    persistenceTtlMs: number
    inputStampFor: (fingerprint: string) => string | null | undefined
    persistence: AgentModelCatalogPersistence | null
    evict: () => void
    // Per-scope sequence high-water mark; survives eviction of the listing that carried it.
    observationSeqs: Map<string, number>
  },
  fingerprint: string,
  agent: string,
  success: AgentModelCatalogSuccess,
  source: AgentModelCatalogSource,
  settled = true,
  accountKnown = settled,
  unchanged = false,
  probed = true
): AgentModelCatalogEntry | null {
  const entryFromSuccess = createAgentModelCatalogEntryFactory(
    state.entries,
    state.retiredObservations,
    state.now
  )
  const previous = state.entries.get(fingerprint)
  const offlineFallback = settled && source === 'discovery' && success.offlineFallback === true
  const recordOfflineFallback = (): void => {
    state.dueEntries.add(fingerprint)
    state.failures.probeFailed(
      fingerprint,
      agent,
      new Error('codex model listing fell back to bundled catalog')
    )
  }
  if (
    offlineFallback &&
    previous !== undefined &&
    !state.retiredObservations.has(fingerprint) &&
    (!independentAgentModelCatalog(agent) || previous.discovered?.complete === true)
  ) {
    if (independentAgentModelCatalog(agent)) {
      state.efforts.catalogAttempted(fingerprint, agent, true)
    }
    recordOfflineFallback()
    return null
  }
  const observed =
    (unchanged ? previous : undefined) ??
    entryFromSuccess(fingerprint, agent, success, source, accountKnown)
  if (!observed) {
    if (settled && source === 'discovery' && independentAgentModelCatalog(agent)) {
      state.failures.probeFailed(fingerprint, agent, new Error('agent listed no models'))
    }
    return null
  }
  const factsChanged =
    previous !== observed &&
    (!previous ||
      previous.unavailable !== observed.unavailable ||
      agentModelCatalogListingKey(previous) !== agentModelCatalogListingKey(observed))
  const stamp = state.inputStampFor(fingerprint) ?? undefined
  const now = state.now()
  let entry = observed
  if (source === 'live') {
    entry = withAgentModelCatalogVerification(observed, previous?.inputStamp, previous?.verifiedAt)
  } else {
    const keepPreviousVerification =
      !factsChanged &&
      previous?.inputStamp === stamp &&
      previous !== undefined &&
      !agentModelListingExpired(previous, now) &&
      isPersistedAgentModelCatalogEntryFresh(previous, now, state.persistenceTtlMs)
    const verified =
      settled &&
      accountKnown &&
      !offlineFallback &&
      success.canPersistVerification !== false &&
      !success.unavailable &&
      (independentAgentModelCatalog(agent) ? success.complete === true : success.complete !== false)
    if (verified && stamp !== undefined) {
      // Renew against the last admitted save, not the latest in-memory listing.
      const last = keepPreviousVerification ? previous?.verifiedAt : undefined
      const verifiedAt = last !== undefined && now - last < state.persistenceTtlMs / 2 ? last : now
      entry = withAgentModelCatalogVerification(observed, stamp, verifiedAt)
    } else if (!settled && observed === previous) {
      // Progress that changed nothing (an expired list mid re-list) must not wake its waiters.
      entry = observed
    } else if (!settled && keepPreviousVerification) {
      entry = withAgentModelCatalogVerification(observed, stamp, previous?.verifiedAt)
    } else {
      entry = withAgentModelCatalogVerification(observed)
    }
  }
  // The observation belongs to the scope: a retired or rebuilt listing keeps the scope's history.
  entry = withObservationFrom(entry, previous) ?? entry
  // Only a complete, settled, non-fallback discovery probe is an observation. A cached read,
  // an incomplete listing, a failure or an offline fallback never reaches this point as one.
  const confirmed =
    source === 'discovery' &&
    settled &&
    accountKnown &&
    !offlineFallback &&
    !success.unavailable &&
    (independentAgentModelCatalog(agent) ? success.complete === true : success.complete !== false)
  // A seeded copy of another listing describes the scope without probing it, so it never confirms.
  if (confirmed && probed) {
    const lastSequence = Math.max(
      previous?.observationSeq ?? 0,
      state.observationSeqs.get(fingerprint) ?? 0
    )
    entry = confirmedObservationEntry(entry, lastSequence, state.now())
  }
  if (entry?.observationSeq !== undefined) {
    state.observationSeqs.set(fingerprint, entry.observationSeq)
  }
  state.retiredObservations.delete(fingerprint)
  state.entries.delete(fingerprint)
  state.entries.set(fingerprint, entry)
  // Live listings cannot clear discovery failures or account-unavailability verdicts.
  if (source === 'discovery') {
    if (offlineFallback) {
      recordOfflineFallback()
    } else {
      if (settled) {
        state.dueEntries.delete(fingerprint)
      }
      if ((settled && accountKnown) || success.unavailable) {
        state.failures.listed(fingerprint, agent, success.origin, success.unavailable)
      }
    }
  }
  if (settled && source === 'discovery' && independentAgentModelCatalog(agent)) {
    state.efforts.catalogAttempted(fingerprint, agent, offlineFallback || success.complete === true)
  }
  const sizeBeforeEvict = state.entries.size
  state.evict()
  const evicted = state.entries.size < sizeBeforeEvict
  if (
    previous !== entry &&
    (factsChanged ||
      previous?.inputStamp !== entry.inputStamp ||
      previous?.verifiedAt !== entry.verifiedAt ||
      previous?.observationSeq !== entry.observationSeq)
  ) {
    state.persistence?.save(() => [...state.entries.values()], evicted ? undefined : [entry])
  }
  return entry
}

export function recordAgentModelCatalogConfiguredDefault(
  state: {
    entries: Map<string, AgentModelCatalogEntry>
    persistence: AgentModelCatalogPersistence | null
    notify: (fingerprint: string) => void
    now: () => number
  },
  fingerprint: string,
  choice: AgentModelCatalogConfiguredChoice | null,
  source?: AgentModelCatalogEntry['live']
): void {
  const previous = state.entries.get(fingerprint)
  const entry = previous && entryWithConfiguredDefault(previous, choice, state.now(), source)
  if (!previous || !entry) {
    return
  }
  state.entries.set(fingerprint, entry)
  if (agentModelCatalogListingKey(previous) !== agentModelCatalogListingKey(entry)) {
    state.persistence?.save(() => [...state.entries.values()], [entry])
  }
  state.notify(fingerprint)
}

export function recordAgentModelCatalogProbeFailure(
  state: {
    entries: Map<string, AgentModelCatalogEntry>
    failures: AgentModelCatalogFailures
    persistence: AgentModelCatalogPersistence | null
  },
  fingerprint: string,
  agent: string,
  error: unknown
): void {
  state.failures.probeFailed(fingerprint, agent, error)
  if (state.failures.get(fingerprint)?.unavailable) {
    invalidateAgentModelCatalogVerification(state, fingerprint)
  }
}

export function invalidateAgentModelCatalogVerification(
  state: {
    entries: Map<string, AgentModelCatalogEntry>
    persistence: AgentModelCatalogPersistence | null
  },
  fingerprint: string
): void {
  const entry = state.entries.get(fingerprint)
  if (entry?.inputStamp) {
    const unverified = withAgentModelCatalogVerification(entry)
    state.entries.set(fingerprint, unverified)
    state.persistence?.save(() => [...state.entries.values()], [unverified])
  }
}

export function createAgentModelCatalogSuccessWriter(
  readState: () => Parameters<typeof writeAgentModelCatalogSuccess>[0]
) {
  return (
    ...args: Parameters<typeof writeAgentModelCatalogSuccess> extends [unknown, ...infer Rest]
      ? Rest
      : never
  ) => writeAgentModelCatalogSuccess(readState(), ...args)
}
