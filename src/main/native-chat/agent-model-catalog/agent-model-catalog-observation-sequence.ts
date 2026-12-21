/**
 * Durable record of the highest observation sequence any run may have issued. A run reserves a
 * block before issuing from it, so a crash, an expired or evicted listing, or a restart can skip
 * numbers but never issue one again.
 */
export type AgentModelCatalogObservationLedger = {
  /** Persists a reservation that starts at or after `from`; returns its range, or null when it cannot. */
  reserve: (from: number, size: number) => { start: number; limit: number } | null
}

export const AGENT_MODEL_CATALOG_OBSERVATION_BLOCK = 1024

export type AgentModelCatalogObservationSequence = ReturnType<
  typeof createAgentModelCatalogObservationSequence
>

/**
 * Issues strictly increasing observation sequences, one counter shared by every scope. A durable
 * store's sequences must outlive the process, so it issues them only from an attached ledger.
 */
export function createAgentModelCatalogObservationSequence(durable: boolean) {
  let ledger: AgentModelCatalogObservationLedger | null = null
  let last = 0
  // Without a ledger an in-memory store issues freely; a durable store issues nothing until one is attached.
  let limit = durable ? 0 : Number.POSITIVE_INFINITY
  return {
    attach(attached: AgentModelCatalogObservationLedger | undefined): void {
      if (attached) {
        ledger = attached
        limit = 0
      }
    },
    /** The next sequence above `floor`, or undefined when no durable reservation covers it. */
    next(floor = 0): number | undefined {
      const candidate = Math.max(last, floor) + 1
      if (!Number.isSafeInteger(candidate)) {
        return undefined
      }
      if (candidate > limit) {
        const granted = ledger?.reserve(candidate, AGENT_MODEL_CATALOG_OBSERVATION_BLOCK) ?? null
        if (!granted || granted.start < candidate || granted.limit < granted.start) {
          return undefined
        }
        limit = granted.limit
        last = granted.start
        return last
      }
      last = candidate
      return last
    }
  }
}
