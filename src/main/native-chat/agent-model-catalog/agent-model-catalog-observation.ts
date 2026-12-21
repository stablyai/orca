import type { AgentModelCatalogEntry } from './agent-model-catalog-entry'

/**
 * Observation fields describe the scope's probe history, not one listing: any rebuild of this
 * entry from its predecessor must carry them, or an unchanged re-listing would look unobserved.
 */
export function withObservationFrom(
  entry: AgentModelCatalogEntry | null,
  previous: AgentModelCatalogEntry | undefined
): AgentModelCatalogEntry | null {
  if (!entry || !previous || entry === previous) {
    return entry
  }
  const confirmedAt = entry.confirmedAt ?? previous.confirmedAt
  const observationSeq = entry.observationSeq ?? previous.observationSeq
  if (confirmedAt === entry.confirmedAt && observationSeq === entry.observationSeq) {
    return entry
  }
  return {
    ...entry,
    ...(confirmedAt !== undefined ? { confirmedAt } : {}),
    ...(observationSeq !== undefined ? { observationSeq } : {})
  }
}

/**
 * Records one confirmed observation of the scope. The sequence advances from the scope's own
 * recorded value, so it cannot run backwards across concurrent probes or restarts.
 */
export function confirmedObservationEntry(
  entry: AgentModelCatalogEntry,
  previous: AgentModelCatalogEntry | undefined,
  now: number
): AgentModelCatalogEntry {
  return {
    ...entry,
    confirmedAt: now,
    observationSeq: (previous?.observationSeq ?? 0) + 1
  }
}
