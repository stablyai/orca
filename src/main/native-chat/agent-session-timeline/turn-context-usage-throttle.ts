export const TURN_CONTEXT_USAGE_MIN_FRACTION_CHANGE = 0.05
export const TURN_CONTEXT_USAGE_MIN_INTERVAL_MS = 15_000
const MAX_TRACKED_TURNS = 64

export type TurnContextUsageSample<TPayload> = {
  turnKey: string
  usedTokens: number
  windowTokens: number | null
  at: number
  payload: TPayload
}

export type TurnContextUsageDecision = 'persist' | 'hold' | 'unchanged'

type TurnContextUsageEntry<TPayload> = {
  persisted: {
    usedTokens: number
    windowTokens: number | null
    at: number
  }
  observed: {
    usedTokens: number
    windowTokens: number | null
    payload?: TPayload
  }
  pending: TPayload | null
  pendingAt: number | null
}

function meetsPercentChange(
  nextUsedTokens: number,
  lastUsedTokens: number,
  windowTokens: number | null
): boolean {
  const delta = Math.abs(nextUsedTokens - lastUsedTokens)
  const denominator = windowTokens !== null && windowTokens > 0 ? windowTokens : lastUsedTokens
  return denominator > 0 && delta / denominator >= TURN_CONTEXT_USAGE_MIN_FRACTION_CHANGE
}

/** Persist turn-row contextUsage on turn open, >=5% change, >=15 s elapsed, or settle; hold intermediate reads. */
export class TurnContextUsageThrottle<TPayload> {
  private readonly turns = new Map<string, TurnContextUsageEntry<TPayload>>()

  constructor(private readonly samePayload?: (left: TPayload, right: TPayload) => boolean) {}

  observe(sample: TurnContextUsageSample<TPayload>, force = false): TurnContextUsageDecision {
    const existing = this.turns.get(sample.turnKey)
    if (!existing) {
      this.storePersisted(sample, sample.payload)
      return 'persist'
    }
    const elapsed = sample.at - existing.persisted.at
    const intervalElapsed = elapsed < 0 || elapsed >= TURN_CONTEXT_USAGE_MIN_INTERVAL_MS
    const sameMeasurement =
      existing.observed.usedTokens === sample.usedTokens &&
      existing.observed.windowTokens === sample.windowTokens &&
      (this.samePayload === undefined ||
        (existing.observed.payload !== undefined &&
          this.samePayload(existing.observed.payload, sample.payload)))
    if (!force && sameMeasurement) {
      if (existing.pending === null || !intervalElapsed) {
        return 'unchanged'
      }
      existing.persisted = {
        usedTokens: sample.usedTokens,
        windowTokens: sample.windowTokens,
        at: sample.at
      }
      existing.observed.payload = sample.payload
      existing.pending = null
      existing.pendingAt = null
      return 'persist'
    }
    existing.observed = {
      usedTokens: sample.usedTokens,
      windowTokens: sample.windowTokens,
      payload: sample.payload
    }
    const shouldPersist =
      force ||
      sample.windowTokens !== existing.persisted.windowTokens ||
      intervalElapsed ||
      meetsPercentChange(sample.usedTokens, existing.persisted.usedTokens, sample.windowTokens)
    if (shouldPersist) {
      existing.persisted = {
        usedTokens: sample.usedTokens,
        windowTokens: sample.windowTokens,
        at: sample.at
      }
      existing.pending = null
      existing.pendingAt = null
      return 'persist'
    }
    existing.pending = sample.payload
    existing.pendingAt = sample.at
    return 'hold'
  }

  recordPersisted(
    sample: Omit<TurnContextUsageSample<TPayload>, 'payload'>,
    payload?: TPayload
  ): void {
    this.storePersisted(sample, payload)
  }

  peekPending(turnKey: string): TPayload | null {
    return this.turns.get(turnKey)?.pending ?? null
  }

  takePending(turnKey: string): TPayload | null {
    const pending = this.turns.get(turnKey)?.pending ?? null
    this.turns.delete(turnKey)
    return pending
  }

  forget(turnKey: string): void {
    this.turns.delete(turnKey)
  }

  /** Persist pending entries while preserving each open turn's throttle baseline across mid-turn barriers. */
  flushAllPending(): TPayload[] {
    const pending: TPayload[] = []
    for (const entry of this.turns.values()) {
      if (entry.pending !== null) {
        pending.push(entry.pending)
        entry.persisted = {
          usedTokens: entry.observed.usedTokens,
          windowTokens: entry.observed.windowTokens,
          at: entry.pendingAt ?? entry.persisted.at
        }
        entry.pending = null
        entry.pendingAt = null
      }
    }
    return pending
  }

  takeAllPending(): TPayload[] {
    const pending: TPayload[] = []
    for (const entry of this.turns.values()) {
      if (entry.pending !== null) {
        pending.push(entry.pending)
      }
    }
    this.turns.clear()
    return pending
  }

  get hasPending(): boolean {
    for (const entry of this.turns.values()) {
      if (entry.pending !== null) {
        return true
      }
    }
    return false
  }

  clear(): void {
    this.turns.clear()
  }

  private storePersisted(
    sample: Omit<TurnContextUsageSample<TPayload>, 'payload'>,
    payload?: TPayload
  ): void {
    this.turns.delete(sample.turnKey)
    this.turns.set(sample.turnKey, {
      persisted: {
        usedTokens: sample.usedTokens,
        windowTokens: sample.windowTokens,
        at: sample.at
      },
      observed: {
        usedTokens: sample.usedTokens,
        windowTokens: sample.windowTokens,
        ...(payload === undefined ? {} : { payload })
      },
      pending: null,
      pendingAt: null
    })
    while (this.turns.size > MAX_TRACKED_TURNS) {
      const oldest = this.turns.keys().next()
      if (oldest.done) {
        break
      }
      this.turns.delete(oldest.value)
    }
  }
}
