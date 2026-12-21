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
 * Records one confirmed observation of the scope under a sequence the store issued for it, which is
 * above any the scope or an earlier run carried, so it cannot run backwards across probes or restarts.
 */
export function confirmedObservationEntry(
  entry: AgentModelCatalogEntry,
  observationSeq: number,
  now: number
): AgentModelCatalogEntry {
  return { ...entry, confirmedAt: now, observationSeq }
}

/**
 * The entry as the scope's history leaves it: a retired or rebuilt listing keeps the scope's
 * observation, and a confirmed probe records a new one. Without a sequence nothing can prove the
 * observation, so it is not recorded as one.
 */
export function observedScopeEntry(
  entry: AgentModelCatalogEntry,
  previous: AgentModelCatalogEntry | undefined,
  confirmed: boolean,
  clock: { now: () => number; nextObservationSeq: (floor?: number) => number | undefined }
): AgentModelCatalogEntry {
  const kept = withObservationFrom(entry, previous) ?? entry
  const sequence = confirmed ? clock.nextObservationSeq(previous?.observationSeq) : undefined
  return sequence === undefined ? kept : confirmedObservationEntry(kept, sequence, clock.now())
}
