import type {
  ProviderRateLimits,
  RateLimitState,
  RateLimitWindow
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { clampUsedPercent } from '../../../../../../shared/agent-usage/display/usage-percentage-display'
import { isClaudeUsageWaitingForClaude } from '../../../../../../shared/agent-usage/status-copy/usage-error-copy'

// Why 30 minutes: the status bar flags kept bars as stale past the same age.
export const CLAUDE_CHAT_USAGE_STALE_MS = 30 * 60_000

/** One saved account's usage on this computer, only from a reading taken for that account. */
export type ClaudeChatAccountUsage =
  /** Never read, or Claude has not run on it yet. */
  | { kind: 'not-read' }
  | { kind: 'reading' }
  /** The read ended without windows; `reading` keeps the host's own words for it. */
  | { kind: 'unavailable'; reading: ProviderRateLimits | null }
  /** This login bills an API key, so it has no plan windows to show. */
  | { kind: 'api-key' }
  | {
      kind: 'windows'
      session: RateLimitWindow | null
      weekly: RateLimitWindow | null
      fable: RateLimitWindow | null
      /** A session or weekly window is spent, so ordinary requests are refused until it resets. */
      limited: boolean
      updatedAt: number
      /** The last refresh failed or is old: the numbers are from `updatedAt`, not now. */
      stale: boolean
      refreshing: boolean
    }

type SelectionSettings = Pick<
  GlobalSettings,
  'activeClaudeManagedAccountId' | 'activeClaudeManagedAccountIdsByRuntime'
> | null

/** The live meter must name the account it read; an inactive entry is already keyed by one. */
function readsAccount(
  reading: ProviderRateLimits,
  accountId: string,
  acceptUnnamed: boolean
): boolean {
  const account = reading.usageMetadata?.readingAccount ?? reading.usageMetadata?.attemptedAccount
  if (!account) {
    return acceptUnnamed
  }
  return account.runtime === 'host' && account.accountId === accountId
}

/** The reading taken for `accountId` on this computer's host runtime, never another account's or a
 *  WSL lane's: the live meter's only while it reads that account on the host, else its own
 *  inactive read. */
export function attributedClaudeAccountReading(
  rateLimits: RateLimitState,
  settings: SelectionSettings,
  accountId: string
): { reading: ProviderRateLimits | null; fetching: boolean } {
  const selected =
    settings?.activeClaudeManagedAccountIdsByRuntime?.host ??
    settings?.activeClaudeManagedAccountId ??
    null
  const live = rateLimits.claude
  if (
    selected === accountId &&
    rateLimits.claudeTarget.runtime === 'host' &&
    live &&
    readsAccount(live, accountId, false)
  ) {
    return { reading: live, fetching: live.status === 'fetching' }
  }
  const inactive = rateLimits.inactiveClaudeAccounts.find((entry) => entry.accountId === accountId)
  const reading =
    inactive?.rateLimits && readsAccount(inactive.rateLimits, accountId, true)
      ? inactive.rateLimits
      : null
  return { reading, fetching: Boolean(inactive?.isFetching) }
}

/** A window past its reset no longer refuses requests, even while its old reading is shown. */
function spent(window: RateLimitWindow | null | undefined, now: number): boolean {
  if (!window || (window.resetsAt !== null && window.resetsAt <= now)) {
    return false
  }
  return clampUsedPercent(window.usedPercent) >= 100
}

export function claudeChatAccountUsage(
  rateLimits: RateLimitState,
  settings: SelectionSettings,
  accountId: string,
  now: number
): ClaudeChatAccountUsage {
  const { reading, fetching } = attributedClaudeAccountReading(rateLimits, settings, accountId)
  if (!reading) {
    return fetching ? { kind: 'reading' } : { kind: 'not-read' }
  }
  const session = reading.session ?? null
  const weekly = reading.weekly ?? null
  const fable = reading.fableWeekly ?? null
  if (!session && !weekly && !fable) {
    if (fetching || reading.status === 'fetching' || reading.status === 'idle') {
      return { kind: 'reading' }
    }
    if (reading.usageMetadata?.apiKeyBilling) {
      return { kind: 'api-key' }
    }
    return isClaudeUsageWaitingForClaude(reading)
      ? { kind: 'not-read' }
      : { kind: 'unavailable', reading }
  }
  return {
    kind: 'windows',
    session,
    weekly,
    fable,
    limited: spent(session, now) || spent(weekly, now),
    updatedAt: reading.updatedAt,
    stale: reading.status === 'error' || now - reading.updatedAt > CLAUDE_CHAT_USAGE_STALE_MS,
    refreshing: fetching || reading.status === 'fetching'
  }
}
