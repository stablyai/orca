import {
  PausedAccountsSchema,
  type PausedAccounts
} from '../../../../../shared/settings/paused-accounts'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../../../shared/agent-accounts/managed-account-types'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

// Mirrors RuntimeAccountController.getSnapshot() / the accounts.subscribe payload.
export type ProviderAccountsSnapshot = {
  claude: ClaudeRateLimitAccountsState
  codex: CodexRateLimitAccountsState
  rateLimits: RateLimitState | null
  // Partial local failures substitute empty state; that half is not an authoritative roster.
  failedProviders?: ('claude' | 'codex')[]
}

function omittedCodebuddySnapshot(): ProviderRateLimits {
  return {
    provider: 'codebuddy',
    session: null,
    weekly: null,
    updatedAt: 0,
    error: null,
    status: 'unavailable'
  }
}

/**
 * Older hosts predate CodeBuddy and omit its slot; publish that omission as a settled
 * unavailable reading. A present null stays a genuine pending first reading.
 */
export function normalizeOmittedCodebuddySlot(
  rateLimits: Omit<RateLimitState, 'codebuddy'> & { codebuddy?: ProviderRateLimits | null }
): RateLimitState {
  // A bare ?? would erase a real pending null; only a missing key means an older host.
  return {
    ...rateLimits,
    codebuddy:
      rateLimits.codebuddy === undefined ? omittedCodebuddySnapshot() : rateLimits.codebuddy
  }
}

/** Older hosts predate CodeBuddy and answer accounts.list without it; their snapshot reads as unavailable. */
export function withCodebuddyStateFallback(snapshot: {
  claude: ClaudeRateLimitAccountsState
  codex: CodexRateLimitAccountsState
  rateLimits:
    | (Omit<RateLimitState, 'codebuddy'> & { codebuddy?: ProviderRateLimits | null })
    | null
    | undefined
  failedProviders?: ('claude' | 'codex')[]
}): ProviderAccountsSnapshot {
  if (!snapshot.rateLimits) {
    // A host whose snapshot predates usage publishes no usage; the roster keeps that state.
    return { ...snapshot, rateLimits: null }
  }
  return { ...snapshot, rateLimits: normalizeOmittedCodebuddySlot(snapshot.rateLimits) }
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
  snapshot?: ProviderAccountsSnapshot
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
