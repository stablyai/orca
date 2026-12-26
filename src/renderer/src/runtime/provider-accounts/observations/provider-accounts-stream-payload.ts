import {
  applyAccountUsageUpdates,
  readAccountUsageDelta
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'
import type { PluginUsageReading } from '../../../../../shared/plugins/contributions/plugin-usage-provider-contribution'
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
  pluginUsageProviders?: PluginUsageReading[]
  // Partial local failures substitute empty state; that half is not an authoritative roster.
  failedProviders?: ('claude' | 'codex')[]
}

export type ProviderAccountsHandlers = {
  onSnapshot: (snapshot: ProviderAccountsSnapshot, pausedAccounts?: PausedAccounts | null) => void
  onSwitching?: (pausedAccounts: PausedAccounts | null) => void
  onError: (error: unknown) => void
  /** Remote only: the stream ended after its first snapshot, so later usage is unverifiable. */
  onClosedAfterSnapshot?: () => void
}

export type ProviderAccountsSubscriptionMessage = {
  type: 'ready' | 'snapshot' | 'switching' | 'end' | 'pluginUsage'
  pluginUsageProviders?: PluginUsageReading[]
  snapshot?: ProviderAccountsSnapshot
  switching?: unknown
}

export function applyProviderUsageDelta(
  latest: ProviderAccountsSnapshot | undefined,
  rosterRevision: number | undefined,
  message: ProviderAccountsSubscriptionMessage
): ProviderAccountsSnapshot | null | undefined {
  if (message.type === 'pluginUsage' && message.pluginUsageProviders) {
    return latest ? { ...latest, pluginUsageProviders: message.pluginUsageProviders } : null
  }
  const delta = readAccountUsageDelta(message)
  if (!delta) {
    return undefined
  }
  if (!latest?.rateLimits || delta.rosterRevision !== rosterRevision) {
    return null
  }
  return { ...latest, rateLimits: applyAccountUsageUpdates(latest.rateLimits, delta.updates) }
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
