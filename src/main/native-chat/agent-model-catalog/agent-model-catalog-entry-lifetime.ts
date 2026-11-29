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
  type AgentModelCatalogEntry,
  type AgentModelCatalogSuccess,
  type AgentModelCatalogSource
} from './agent-model-catalog-entry'

export function agentModelCatalogEntryIsStale(
  entry: AgentModelCatalogEntry,
  due: boolean,
  now: number
): boolean {
  return due || !entry.discovered || now >= (entry.seen?.relistAfter ?? Infinity)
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

export const AGENT_MODEL_CATALOG_MAX_ENTRIES_PER_AGENT = 8

/** Merge hydrated rows behind any in-process listings so over-cap eviction trims older rows first. */
export function hydrateAgentModelCatalogEntries(
  entries: Map<string, AgentModelCatalogEntry>,
  dueEntries: Set<string>,
  loaded: readonly AgentModelCatalogEntry[]
): void {
  if (loaded.length === 0) {
    return
  }
  const inProcess = new Map(entries)
  entries.clear()
  for (const entry of loaded) {
    if (!inProcess.has(entry.fingerprint)) {
      entries.set(entry.fingerprint, entry)
      dueEntries.add(entry.fingerprint)
    }
  }
  for (const [fingerprint, entry] of inProcess) {
    entries.set(fingerprint, entry)
  }
}

export function evictAgentModelCatalogEntries(
  entries: Map<string, AgentModelCatalogEntry>,
  dueEntries: Set<string>,
  partialAttempts: Map<string, { agent: string; at: number }>,
  cap: number,
  retiredObservations: Set<string>,
  maxPerAgent = AGENT_MODEL_CATALOG_MAX_ENTRIES_PER_AGENT
): boolean {
  const before = entries.size
  if (entries.size > maxPerAgent) {
    const counts = new Map<string, number>()
    let hasExcess = false
    for (const entry of entries.values()) {
      const next = (counts.get(entry.agent) ?? 0) + 1
      counts.set(entry.agent, next)
      if (next > maxPerAgent) {
        hasExcess = true
      }
    }
    if (hasExcess) {
      for (const [key, entry] of entries) {
        const count = counts.get(entry.agent) ?? 0
        if (count <= maxPerAgent) {
          continue
        }
        entries.delete(key)
        dueEntries.delete(key)
        partialAttempts.delete(key)
        retiredObservations.delete(key)
        counts.set(entry.agent, count - 1)
      }
    }
  }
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
    source: AgentModelCatalogSource
  ) => {
    const previous = retiredObservations.has(fingerprint) ? undefined : entries.get(fingerprint)
    // A later write is newer even within one millisecond, so an equally long probe replaces a chat's.
    const clock = now()
    const at = Math.max(clock, seenRowsTiebreak(agent, previous))
    return withSeenRows(
      agentModelCatalogEntryWithSuccess(previous, { agent, fingerprint }, success, source, at),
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
    entryFromSuccess: ReturnType<typeof createAgentModelCatalogEntryFactory>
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
  const entry =
    (unchanged ? state.entries.get(fingerprint) : undefined) ??
    state.entryFromSuccess(fingerprint, agent, success, source)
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
  // Unchanged per-turn listings need no disk write.
  if (
    previous !== entry &&
    (!previous || agentModelCatalogListingKey(previous) !== agentModelCatalogListingKey(entry))
  ) {
    state.persistence?.save(() => [...state.entries.values()], evicted ? undefined : [entry])
  }
  return entry
}

export function createAgentModelCatalogSuccessWriter(
  readState: () => Parameters<typeof writeAgentModelCatalogSuccess>[0]
) {
  return (
    fingerprint: string,
    agent: string,
    success: AgentModelCatalogSuccess,
    source: AgentModelCatalogSource,
    settled = true,
    accountKnown = settled,
    unchanged = false
  ) =>
    writeAgentModelCatalogSuccess(
      readState(),
      fingerprint,
      agent,
      success,
      source,
      settled,
      accountKnown,
      unchanged
    )
}
