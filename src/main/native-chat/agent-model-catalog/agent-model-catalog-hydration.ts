import {
  independentAgentModelCatalog,
  listsModelContextWindows
} from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import {
  AGENT_MODEL_CATALOG_FAILURE_TTL_MS,
  type AgentModelCatalogFailures
} from './agent-model-catalog-failures'
import type { AgentModelCatalogInputs } from './agent-model-catalog-inputs'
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
  if (
    listsModelContextWindows(entry.agent) &&
    discovered.models.every((model) => model.contextWindows === undefined)
  ) {
    return false
  }
  const age = now - (entry.verifiedAt ?? Infinity)
  return age >= 0 && age < ttlMs
}

/** Merge hydrated rows behind any in-process listings so over-cap eviction trims older rows first. */
export function hydratePersistedAgentModelCatalogEntries(
  state: {
    entries: Map<string, AgentModelCatalogEntry>
    dueEntries: Set<string>
    failures: AgentModelCatalogFailures
    inputs: AgentModelCatalogInputs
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
    if (!inProcess.has(saved.fingerprint)) {
      const observedStamp = state.inputs.stampFor(saved.fingerprint)
      let entry = state.inputs.reconcileLoaded(saved)
      if (state.failures.get(saved.fingerprint)?.unavailable) {
        entry = withAgentModelCatalogVerification(entry)
      }
      invalidated ||= entry !== saved
      const age = clock - entry.fetchedAt
      const fallback =
        entry.inputStamp && !entry.unavailable && age >= 0 && age < state.persistenceTtlMs
          ? entry.startupFallback
          : undefined
      // Give a recovered provider one chance on restart. A stalled plugin must not launch on every boot.
      if (fallback && !fallback.restarted) {
        entry = {
          ...entry,
          startupFallback: {
            retryAt: fallback.retryAt ?? entry.fetchedAt + AGENT_MODEL_CATALOG_FAILURE_TTL_MS,
            restarted: true
          }
        }
      }
      state.entries.set(entry.fingerprint, entry)
      const stamp = entry.inputStamp ?? entry.hermesRetention?.stamp
      if (
        (!fallback &&
          !entry.hermesRetention &&
          !isPersistedAgentModelCatalogEntryFresh(entry, clock, state.persistenceTtlMs)) ||
        (observedStamp !== undefined && observedStamp !== stamp)
      ) {
        state.dueEntries.add(entry.fingerprint)
      }
      if (stamp !== undefined && observedStamp === undefined) {
        hydratedStamps.push([entry.fingerprint, stamp])
      }
    }
  }
  for (const [fingerprint, entry] of inProcess) {
    state.entries.set(fingerprint, entry)
  }
  const evicted = state.evict()
  for (const [fingerprint, stamp] of hydratedStamps) {
    if (state.entries.has(fingerprint) && state.inputs.stampFor(fingerprint) === undefined) {
      state.inputs.hydrateStamp(fingerprint, stamp)
    }
  }
  return evicted || invalidated
}

export function withAgentModelCatalogVerification(
  entry: AgentModelCatalogEntry,
  inputStamp?: string,
  verifiedAt?: number
): AgentModelCatalogEntry {
  if (entry.inputStamp === inputStamp && entry.verifiedAt === verifiedAt) {
    return entry
  }
  const { inputStamp: _previousStamp, verifiedAt: _previousVerification, ...rest } = entry
  return inputStamp === undefined || verifiedAt === undefined
    ? rest
    : { ...rest, inputStamp, verifiedAt }
}
