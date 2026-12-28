import {
  PausedAccountsSchema,
  type PausedAccounts
} from '../../../../../shared/settings/paused-accounts'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../../../shared/agent-accounts/managed-account-types'
import type { RateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

// Mirrors OrcaRuntime.getAccountsSnapshot() / the accounts.subscribe payload.
export type ProviderAccountsSnapshot = {
  claude: ClaudeRateLimitAccountsState
  codex: CodexRateLimitAccountsState
  rateLimits: RateLimitState | null
  // Partial local failures substitute empty state; that half is not an authoritative roster.
  failedProviders?: ('claude' | 'codex')[]
}

type HostRateLimitState = Omit<RateLimitState, 'ollama'> & { ollama?: RateLimitState['ollama'] }

export type ProviderAccountsHostSnapshot = Omit<ProviderAccountsSnapshot, 'rateLimits'> & {
  rateLimits: HostRateLimitState | null
}

export function normalizeProviderAccountsSnapshot(
  snapshot: ProviderAccountsHostSnapshot
): ProviderAccountsSnapshot {
  return {
    ...snapshot,
    rateLimits: snapshot.rateLimits
      ? { ...snapshot.rateLimits, ollama: snapshot.rateLimits.ollama ?? null }
      : null
  }
}

export type ProviderAccountsHandlers = {
  onSnapshot: (snapshot: ProviderAccountsSnapshot, pausedAccounts?: PausedAccounts | null) => void
  onSwitching?: (pausedAccounts: PausedAccounts | null) => void
  onError: (error: unknown) => void
  /** Remote only: the stream ended after its first snapshot, so later usage is unverifiable. */
  onClosedAfterSnapshot?: () => void
}

export type ProviderAccountsSubscriptionMessage = {
  type: 'ready' | 'snapshot' | 'switching' | 'end'
  snapshot?: ProviderAccountsHostSnapshot
  switching?: unknown
}

export function readPausedAccounts(switching: unknown): PausedAccounts | null | undefined {
  if (switching === null) {
    return null
  }
  if (
    !switching ||
    typeof switching !== 'object' ||
    !('automaticAccountSwitching' in switching) ||
    switching.automaticAccountSwitching !== true ||
    !('pausedAccounts' in switching)
  ) {
    return undefined
  }
  const parsed = PausedAccountsSchema.safeParse(switching.pausedAccounts)
  return parsed.success ? parsed.data : undefined
}
