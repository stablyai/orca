import { independentAgentModelCatalog } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import type { AgentModelCatalogFailures } from './agent-model-catalog-failures'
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
    const savedStamp = saved.inputStamp ?? saved.configured?.inputStamp
    const stampChanged =
      observedStamp !== undefined &&
      observedStamp !== null &&
      savedStamp !== undefined &&
      observedStamp !== savedStamp
    let entry =
      stampChanged && saved.configured !== null
        ? withoutAgentModelCatalogConfiguredDefault(saved)
        : saved
    if (
      state.failures.get(saved.fingerprint)?.unavailable ||
      (stampChanged && saved.configured !== null)
    ) {
      entry = withAgentModelCatalogVerification(entry)
    }
    if (stampChanged) {
      state.noteInputChange?.(entry.fingerprint)
    }
    invalidated ||= entry !== saved
    state.entries.set(entry.fingerprint, entry)
    if (
      !isPersistedAgentModelCatalogEntryFresh(entry, clock, state.persistenceTtlMs) ||
      (observedStamp !== undefined && observedStamp !== entry.inputStamp)
    ) {
      state.dueEntries.add(entry.fingerprint)
    }
    if (observedStamp === undefined || observedStamp === null) {
      if (saved.inputStamp !== undefined) {
        hydratedStamps.push([entry.fingerprint, saved.inputStamp, observedStamp === undefined])
      } else if (entry.configured?.inputStamp !== undefined) {
        hydratedStamps.push([entry.fingerprint, entry.configured.inputStamp, false])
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
