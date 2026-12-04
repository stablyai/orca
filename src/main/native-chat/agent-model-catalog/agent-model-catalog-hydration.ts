import { independentAgentModelCatalog } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import type { AgentModelCatalogFailures } from './agent-model-catalog-failures'
import type { AgentModelCatalogEntry } from './agent-model-catalog-entry'

export const AGENT_MODEL_CATALOG_PERSISTENCE_TTL_MS = 6 * 60 * 60_000

export function isPersistedAgentModelCatalogEntryFresh(
  entry: AgentModelCatalogEntry,
  now: number,
  ttlMs: number = AGENT_MODEL_CATALOG_PERSISTENCE_TTL_MS
): boolean {
  const { discovered } = entry
  if (!entry.inputStamp || !discovered || discovered.models.length === 0 || entry.unavailable) {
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
  const age = now - at
  // Listing order breaks same-tick ties by advancing a timestamp.
  return Number.isFinite(at) && ttlMs > 0 && age >= -1_000 && age < ttlMs
}

/** Merge hydrated rows behind any in-process listings so over-cap eviction trims older rows first. */
export function hydratePersistedAgentModelCatalogEntries(
  state: {
    entries: Map<string, AgentModelCatalogEntry>
    dueEntries: Set<string>
    failures: AgentModelCatalogFailures
    inputStampFor: (fingerprint: string) => string | null | undefined
    hydrateStamp: (fingerprint: string, stamp: string) => void
    evict: () => boolean
    now: () => number
    persistenceTtlMs: number
  },
  loaded: readonly AgentModelCatalogEntry[]
): boolean {
  if (loaded.length === 0) {
    return false
  }
  const hydratedStamps: [string, string][] = []
  const clock = state.now()
  const inProcess = new Map(state.entries)
  state.entries.clear()
  let invalidated = false
  for (const saved of loaded) {
    const entry = state.failures.get(saved.fingerprint)?.unavailable
      ? withAgentModelCatalogInputStamp(saved, undefined)
      : saved
    if (!inProcess.has(entry.fingerprint)) {
      invalidated ||= entry !== saved
      state.entries.set(entry.fingerprint, entry)
      const observedStamp = state.inputStampFor(entry.fingerprint)
      if (
        !isPersistedAgentModelCatalogEntryFresh(entry, clock, state.persistenceTtlMs) ||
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
  return evicted || invalidated
}

export function withAgentModelCatalogInputStamp(
  entry: AgentModelCatalogEntry,
  inputStamp: string | undefined
): AgentModelCatalogEntry {
  if (entry.inputStamp === inputStamp) {
    return entry
  }
  const { inputStamp: _previousStamp, ...rest } = entry
  return inputStamp === undefined ? rest : { ...rest, inputStamp }
}
