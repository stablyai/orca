import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

type RecoveryWindowKey = 'session' | 'weekly' | 'monthly' | 'fableWeekly'
const RECOVERY_WINDOWS: readonly RecoveryWindowKey[] = [
  'session',
  'weekly',
  'monthly',
  'fableWeekly'
]

function finiteResetAt(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function regressedReading(previous: ProviderRateLimits, next: ProviderRateLimits): boolean {
  if (next.updatedAt < previous.updatedAt) {
    return true
  }
  for (const key of RECOVERY_WINDOWS) {
    const before = previous[key]
    const after = next[key]
    if (!before || !after) {
      continue
    }
    const beforeReset = finiteResetAt(before.resetsAt)
    const afterReset = finiteResetAt(after.resetsAt)
    if (beforeReset !== null && afterReset !== null) {
      if (afterReset < beforeReset) {
        return true
      }
      if (afterReset === beforeReset && after.usedPercent < before.usedPercent) {
        return true
      }
    } else if (afterReset === null && after.usedPercent < before.usedPercent) {
      return true
    }
  }
  return false
}

/** Keeps recovery from trusting a re-posted stale reading whose window went backwards. */
export class RecoveryReadingGuard {
  private readonly accepted = new Map<string, ProviderRateLimits>()

  accept(provider: string, slotKey: string, reading: ProviderRateLimits): ProviderRateLimits {
    if (reading.status !== 'ok' || reading.error !== null) {
      return reading
    }
    const key = `${provider}\0${slotKey}`
    const previous = this.accepted.get(key)
    if (!previous) {
      this.accepted.set(key, reading)
      return reading
    }
    if (regressedReading(previous, reading)) {
      return previous
    }
    this.accepted.set(key, reading)
    return reading
  }
}

export function guardRecoveryObservations(
  provider: 'claude' | 'codex',
  observations: ReadonlyMap<string, ProviderRateLimits>,
  guard: RecoveryReadingGuard | undefined
): ReadonlyMap<string, ProviderRateLimits>
export function guardRecoveryObservations(
  provider: 'claude' | 'codex',
  observations: ReadonlyMap<string, ProviderRateLimits> | undefined,
  guard: RecoveryReadingGuard | undefined
): ReadonlyMap<string, ProviderRateLimits> | undefined
export function guardRecoveryObservations(
  provider: 'claude' | 'codex',
  observations: ReadonlyMap<string, ProviderRateLimits> | undefined,
  guard: RecoveryReadingGuard | undefined
): ReadonlyMap<string, ProviderRateLimits> | undefined {
  if (!observations || !guard) {
    return observations
  }
  let changed = false
  const guarded = new Map<string, ProviderRateLimits>()
  for (const [key, reading] of observations) {
    const accepted = guard.accept(provider, key, reading)
    if (accepted !== reading) {
      changed = true
    }
    guarded.set(key, accepted)
  }
  return changed ? guarded : observations
}
