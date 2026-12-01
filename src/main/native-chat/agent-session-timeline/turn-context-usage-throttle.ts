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
  }
  pending: TPayload | null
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

  observe(sample: TurnContextUsageSample<TPayload>, force = false): TurnContextUsageDecision {
    const existing = this.turns.get(sample.turnKey)
    if (!existing) {
      this.storePersisted(sample)
      return 'persist'
    }
    if (
      !force &&
      existing.observed.usedTokens === sample.usedTokens &&
      existing.observed.windowTokens === sample.windowTokens
    ) {
      return 'unchanged'
    }
    existing.observed = { usedTokens: sample.usedTokens, windowTokens: sample.windowTokens }
    const elapsed = sample.at - existing.persisted.at
    const shouldPersist =
      force ||
      sample.windowTokens !== existing.persisted.windowTokens ||
      elapsed < 0 ||
      elapsed >= TURN_CONTEXT_USAGE_MIN_INTERVAL_MS ||
      meetsPercentChange(sample.usedTokens, existing.persisted.usedTokens, sample.windowTokens)
    if (shouldPersist) {
      existing.persisted = {
        usedTokens: sample.usedTokens,
        windowTokens: sample.windowTokens,
        at: sample.at
      }
      existing.pending = null
      return 'persist'
    }
    existing.pending = sample.payload
    return 'hold'
  }

  recordPersisted(sample: Omit<TurnContextUsageSample<TPayload>, 'payload'>): void {
    this.storePersisted(sample)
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

  private storePersisted(sample: Omit<TurnContextUsageSample<TPayload>, 'payload'>): void {
    this.turns.delete(sample.turnKey)
    this.turns.set(sample.turnKey, {
      persisted: {
        usedTokens: sample.usedTokens,
        windowTokens: sample.windowTokens,
        at: sample.at
      },
      observed: {
        usedTokens: sample.usedTokens,
        windowTokens: sample.windowTokens
      },
      pending: null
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
