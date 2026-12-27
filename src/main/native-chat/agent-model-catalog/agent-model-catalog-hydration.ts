import { independentAgentModelCatalog } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import {
  AGENT_MODEL_CATALOG_FAILURE_TTL_MS,
  type AgentModelCatalogFailures
} from './agent-model-catalog-failures'
import type { AgentModelCatalogEntry } from './agent-model-catalog-entry'
import { withoutAgentModelCatalogConfiguredDefault } from './agent-model-catalog-inputs'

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
  const age = now - (entry.verifiedAt ?? Infinity)
  return age >= 0 && age < ttlMs
}

/** Merge hydrated rows behind any in-process listings so over-cap eviction trims older rows first. */
export function hydratePersistedAgentModelCatalogEntries(
  state: {
    entries: Map<string, AgentModelCatalogEntry>
    dueEntries: Set<string>
    failures: AgentModelCatalogFailures
    inputStampFor: (fingerprint: string) => string | null | undefined
    hydrateStamp: (fingerprint: string, stamp: string, seedObserved?: boolean) => void
    noteInputChange?: (fingerprint: string) => void
    evict: () => boolean
    now: () => number
    persistenceTtlMs: number
  },
  loaded: readonly AgentModelCatalogEntry[]
): boolean {
  if (loaded.length === 0) {
    return false
  }
  const hydratedStamps: [string, string, boolean][] = []
  const clock = state.now()
  const inProcess = new Map(state.entries)
  state.entries.clear()
  let invalidated = false
  for (const saved of loaded) {
    if (inProcess.has(saved.fingerprint)) {
      continue
    }
    const observedStamp = state.inputStampFor(saved.fingerprint)
    const hasObservedConcrete = observedStamp !== undefined && observedStamp !== null
    const configuredStamp = saved.configured?.inputStamp ?? saved.inputStamp
    const configuredChanged =
      hasObservedConcrete &&
      saved.configured !== null &&
      configuredStamp !== undefined &&
      observedStamp !== configuredStamp
    const discoveryChanged =
      hasObservedConcrete && saved.inputStamp !== undefined && observedStamp !== saved.inputStamp
    let entry = configuredChanged ? withoutAgentModelCatalogConfiguredDefault(saved) : saved
    if (
      state.failures.get(saved.fingerprint)?.unavailable ||
      (discoveryChanged && saved.configured !== null)
    ) {
      entry = withAgentModelCatalogVerification(entry)
    }
    if (configuredChanged || (discoveryChanged && saved.configured === null)) {
      state.noteInputChange?.(entry.fingerprint)
    }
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
    invalidated ||= entry !== saved
    state.entries.set(entry.fingerprint, entry)
    if (
      (!fallback &&
        !isPersistedAgentModelCatalogEntryFresh(entry, clock, state.persistenceTtlMs)) ||
      (observedStamp !== undefined && observedStamp !== entry.inputStamp)
    ) {
      state.dueEntries.add(entry.fingerprint)
    }
    if (observedStamp === undefined || observedStamp === null) {
      const configuredSeed = entry.configured?.inputStamp
      if (configuredSeed !== undefined) {
        hydratedStamps.push([
          entry.fingerprint,
          configuredSeed,
          observedStamp === undefined && configuredSeed === saved.inputStamp
        ])
      } else if (saved.inputStamp !== undefined) {
        hydratedStamps.push([entry.fingerprint, saved.inputStamp, observedStamp === undefined])
      }
    }
  }
  for (const [fingerprint, entry] of inProcess) {
    state.entries.set(fingerprint, entry)
  }
  const evicted = state.evict()
  for (const [fingerprint, stamp, seedObserved] of hydratedStamps) {
    if (state.entries.has(fingerprint)) {
      state.hydrateStamp(fingerprint, stamp, seedObserved)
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
