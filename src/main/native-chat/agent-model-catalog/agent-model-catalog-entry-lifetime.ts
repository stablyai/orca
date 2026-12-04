import {
  independentAgentModelCatalog,
  usesModelSpecificAcpEfforts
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

export const AGENT_MODEL_CATALOG_PERSISTENCE_TTL_MS = 6 * 60 * 60_000

export function agentModelCatalogEntryIsStale(
  entry: AgentModelCatalogEntry,
  due: boolean,
  now: number
): boolean {
  return due || !entry.discovered || now >= (entry.seen?.relistAfter ?? Infinity)
}

export function isPersistedAgentModelCatalogEntryFresh(
  entry: AgentModelCatalogEntry,
  now: number,
  ttlMs: number = AGENT_MODEL_CATALOG_PERSISTENCE_TTL_MS
): boolean {
  const { discovered } = entry
  if (!discovered || discovered.models.length === 0 || entry.unavailable) {
    return false
  }
  if (
    independentAgentModelCatalog(entry.agent)
      ? discovered.complete !== true
      : discovered.complete === false
  ) {
    return false
  }
  const at = Math.min(entry.fetchedAt, discovered.at)
  return Number.isFinite(at) && now - at < ttlMs
}

/** Merge hydrated rows behind any in-process listings so over-cap eviction trims older rows first. */
export function hydratePersistedAgentModelCatalogEntries(
  state: {
    entries: Map<string, AgentModelCatalogEntry>
    dueEntries: Set<string>
    inputStampFor: (fingerprint: string) => string | undefined
    hydrateStamp: (fingerprint: string, stamp: string) => void
    evict: () => boolean
    now: () => number
  },
  loaded: readonly AgentModelCatalogEntry[],
  persistenceTtlMs: number
): boolean {
  if (loaded.length === 0) {
    return false
  }
  const hydratedStamps: [string, string][] = []
  const clock = state.now()
  const inProcess = new Map(state.entries)
  state.entries.clear()
  for (const entry of loaded) {
    if (!inProcess.has(entry.fingerprint)) {
      state.entries.set(entry.fingerprint, entry)
      const observedStamp = state.inputStampFor(entry.fingerprint)
      if (
        !isPersistedAgentModelCatalogEntryFresh(entry, clock, persistenceTtlMs) ||
        (observedStamp !== undefined && observedStamp !== entry.inputStamp)
      ) {
        state.dueEntries.add(entry.fingerprint)
      }
      if (entry.inputStamp !== undefined && observedStamp === undefined) {
        hydratedStamps.push([entry.fingerprint, entry.inputStamp])
      }
    }
  }
  for (const [fingerprint, entry] of inProcess) {
    state.entries.set(fingerprint, entry)
  }
  const evicted = state.evict()
  for (const [fingerprint, stamp] of hydratedStamps) {
    if (state.entries.has(fingerprint) && state.inputStampFor(fingerprint) === undefined) {
      state.hydrateStamp(fingerprint, stamp)
    }
  }
  return evicted
}

export function recordAgentModelCatalogPartialAttempt(
  attempts: Map<string, { agent: string; at: number }>,
  key: string,
  agent: string,
  now: number,
  cap: number
): void {
  attempts.set(key, { agent, at: now })
  while (attempts.size > cap) {
    const oldest = attempts.keys().next().value
    if (oldest !== undefined) {
      attempts.delete(oldest)
    }
  }
}

export function agentModelEffortProbeDue(
  entry: AgentModelCatalogEntry | undefined,
  attempts: Map<string, { agent: string; at: number }>,
  model: string | undefined
): boolean {
  if (!model || !entry || !usesModelSpecificAcpEfforts(entry.agent)) {
    return false
  }
  return (
    entry.models.some((row) => row.id === model && row.effortsKnown === false) &&
    !attempts.has(JSON.stringify([entry.fingerprint, model]))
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
  now: () => number,
  inputStampFor?: (fingerprint: string) => string | undefined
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
        source === 'discovery' ? inputStampFor?.(fingerprint) : undefined,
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
    inputStampFor: (fingerprint: string) => string | undefined
    persistence: AgentModelCatalogPersistence | null
    evict: () => void
  },
  fingerprint: string,
  agent: string,
  success: AgentModelCatalogSuccess,
  source: AgentModelCatalogSource,
  settled = true,
  accountKnown = settled,
  unchanged = false
): AgentModelCatalogEntry | null {
  const entryFromSuccess = createAgentModelCatalogEntryFactory(
    state.entries,
    state.retiredObservations,
    state.now,
    state.inputStampFor
  )
  const entry =
    (unchanged ? state.entries.get(fingerprint) : undefined) ??
    entryFromSuccess(fingerprint, agent, success, source, accountKnown)
  if (!entry) {
    if (settled && source === 'discovery' && independentAgentModelCatalog(agent)) {
      state.failures.probeFailed(fingerprint, agent, new Error('agent listed no models'))
    }
    return null
  }
  state.retiredObservations.delete(fingerprint)
  const previous = state.entries.get(fingerprint)
  state.entries.delete(fingerprint)
  state.entries.set(fingerprint, entry)
  // Live listings cannot clear discovery failures or account-unavailability verdicts.
  if (source === 'discovery') {
    if (settled) {
      state.dueEntries.delete(fingerprint)
    }
    if (accountKnown || success.unavailable) {
      state.failures.listed(fingerprint, agent, success.origin, success.unavailable)
    }
  }
  if (settled && source === 'discovery' && independentAgentModelCatalog(agent)) {
    state.efforts.catalogAttempted(fingerprint, agent, success.complete === true)
  }
  const sizeBeforeEvict = state.entries.size
  state.evict()
  const evicted = state.entries.size < sizeBeforeEvict
  const clock = state.now()
  const renewedDiscovery =
    source === 'discovery' &&
    previous !== undefined &&
    isPersistedAgentModelCatalogEntryFresh(entry, clock, state.persistenceTtlMs) &&
    (!isPersistedAgentModelCatalogEntryFresh(previous, clock, state.persistenceTtlMs) ||
      (previous.discovered !== null &&
        entry.discovered !== null &&
        entry.discovered.at - previous.discovered.at >= state.persistenceTtlMs / 2))
  // Unchanged per-turn listings need no disk write; stamp, availability, and TTL renewals persist.
  if (
    previous !== entry &&
    (!previous ||
      previous.inputStamp !== entry.inputStamp ||
      previous.unavailable !== entry.unavailable ||
      renewedDiscovery ||
      agentModelCatalogListingKey(previous) !== agentModelCatalogListingKey(entry))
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

export function createAgentModelCatalogSuccessWriter(
  readState: () => Parameters<typeof writeAgentModelCatalogSuccess>[0]
) {
  return (
    ...args: Parameters<typeof writeAgentModelCatalogSuccess> extends [unknown, ...infer Rest]
      ? Rest
      : never
  ) => writeAgentModelCatalogSuccess(readState(), ...args)
}
