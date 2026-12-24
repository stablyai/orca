import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

/** One WSL distro's Antigravity reading, or why this desktop has none for it. */
export type WslAntigravityUsage =
  | { kind: 'read'; reading: ProviderRateLimits | null }
  | { kind: 'failed'; reason: 'unreachable' | 'unsupported-owner' }
  | { kind: 'pending' }

export type WslAntigravityUsageEntry = {
  usage: WslAntigravityUsage
  accounts: AntigravityAccountUsage[]
  expiresAt: number
  /** Consecutive mid-fetch login switches; each one doubles the retry wait up to the TTL. */
  attempts: number
  /** Consecutive transient errors; each one doubles automatic retry backoff up to MAX_ERROR_BACKOFF_MS. */
  errorStreak: number
  /** True when the entry holds an interactive sign-in suppression that resists LRU eviction. */
  signInHold?: boolean
}
