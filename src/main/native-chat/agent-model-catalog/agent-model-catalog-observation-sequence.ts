/**
 * Durable record of the highest observation sequence any run may have issued. A run reserves a
 * block before issuing from it, so a crash, an expired or evicted listing, or a restart can skip
 * numbers but never issue one again.
 */
export type AgentModelCatalogObservationLedger = {
  /** Whether this process alone may issue from the ledger now; a lost or refused owner issues nothing. */
  owns: () => boolean
  /** The ledger did not exist when opened, so nothing in it vouches for earlier sequences. */
  created?: boolean
  /** Gives up ownership; a process that ends without it is reclaimed as a dead holder. */
  close?: () => void
  /** The recorded reservation (0 when none exists yet), or null when it cannot be trusted. */
  reserved: () => number | null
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
  // Every sequence at or below `last` may already exist, here or from an earlier run.
  let last = 0
  // Without a ledger an in-memory store issues freely; a durable store issues nothing until one is attached.
  let limit = durable ? 0 : Number.POSITIVE_INFINITY
  let trusted = !durable
  return {
    attach(attached: AgentModelCatalogObservationLedger | undefined): void {
      if (!attached) {
        return
      }
      const reserved = attached.reserved()
      ledger = attached
      trusted = reserved !== null
      last = Math.max(last, reserved ?? 0)
      limit = last
    },
    /**
     * Restored observations without the ledger that issued them mean that ledger was lost: starting
     * a new one could hand out their numbers again, so nothing is issued or proven.
     */
    reconcile(highestRestored: number): void {
      if (ledger?.created && highestRestored > 0) {
        trusted = false
      }
    },
    /**
     * The highest sequence that may exist now, so any later one proves an observation made after
     * this call; undefined when an untrusted or missing ledger leaves that unknown.
     */
    issued(): number | undefined {
      return trusted && (ledger?.owns() ?? true) ? last : undefined
    },
    /** The next sequence above `floor`, or undefined when no durable reservation covers it. */
    next(floor = 0): number | undefined {
      const candidate = Math.max(last, floor) + 1
      // Even a block already reserved is issued only while this process still owns the ledger.
      if (!trusted || !(ledger?.owns() ?? true) || !Number.isSafeInteger(candidate)) {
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
