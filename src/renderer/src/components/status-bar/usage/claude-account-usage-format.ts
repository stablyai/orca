import type {
  InactiveAccountUsage,
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  ClaudeManagedAccountSummary,
  ClaudeRateLimitAccountsState
} from '../../../../../shared/agent-accounts/managed-account-types'
import { claudeAccountIdentityKey } from '../../../../../shared/claude-account-identity'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'

const ALIAS_MAX_CHARS = 16

/** A saved Claude account's last reading, named for the footer's per-account Usage format. */
export type ClaudeAccountUsageReading = {
  /** React key only; never rendered. */
  key: string
  alias: string
  limits: ProviderRateLimits
}

/** The account's custom name, else a short code; never its email or raw id, since the footer is always on screen. */
export function getUsageFormatAccountAlias(
  account: Pick<ClaudeManagedAccountSummary, 'id' | 'displayName'>
): string {
  const name = [...(account.displayName?.trim() ?? '')]
  if (name.length > 0 && !name.includes('@')) {
    return name.length > ALIAS_MAX_CHARS
      ? `${name.slice(0, ALIAS_MAX_CHARS - 1).join('')}…`
      : name.join('')
  }
  // Why FNV-1a: the same saved record keeps its code across restarts.
  let hash = 0x811c9dc5
  for (let index = 0; index < account.id.length; index++) {
    hash = Math.imul(hash ^ account.id.charCodeAt(index), 0x01000193)
  }
  return `#${(hash >>> 0).toString(36).slice(-4).padStart(4, '0')}`
}

function identityKey(account: ClaudeManagedAccountSummary): string {
  return claudeAccountIdentityKey(account) ?? `record:${account.id}`
}

/** Only a fresh reading of the record's own login; a covered record is read from System default's. */
function isOwnReading(limits: ProviderRateLimits, accountId: string): boolean {
  const slot = limits.usageMetadata?.readingAccount
  return limits.status === 'ok' && hasUsageData(limits) && (!slot || slot.accountId === accountId)
}

/**
 * Saved accounts no runtime is using that already have their own ok reading, one per login, in
 * roster order. Fetches nothing.
 */
export function getClaudeAccountUsageReadings(
  roster: ClaudeRateLimitAccountsState,
  inactive: readonly InactiveAccountUsage[]
): ClaudeAccountUsageReading[] {
  const activeIds = new Set([
    roster.activeAccountIdsByRuntime?.host ?? roster.activeAccountId,
    ...Object.values(roster.activeAccountIdsByRuntime?.wsl ?? {})
  ])
  const readings = new Map(inactive.map((entry) => [entry.accountId, entry.rateLimits]))
  // Why identity: duplicate records of one login fold together in the switcher, so here too.
  const seen = new Set(
    roster.accounts.filter((account) => activeIds.has(account.id)).map(identityKey)
  )
  return roster.accounts.flatMap((account) => {
    const limits = readings.get(account.id)
    const key = identityKey(account)
    if (
      !limits ||
      activeIds.has(account.id) ||
      seen.has(key) ||
      !isOwnReading(limits, account.id)
    ) {
      return []
    }
    seen.add(key)
    return [{ key: account.id, alias: getUsageFormatAccountAlias(account), limits }]
  })
}

function unlessReset(
  usageWindow: RateLimitWindow | null | undefined,
  now: number
): RateLimitWindow | null {
  const resetsAt = usageWindow?.resetsAt
  return resetsAt != null && resetsAt <= now ? null : (usageWindow ?? null)
}

/** Nothing refetches a saved account here, so a window that already reset would show its old use. */
export function withoutResetWindows(limits: ProviderRateLimits, now: number): ProviderRateLimits {
  return {
    ...limits,
    session: unlessReset(limits.session, now),
    weekly: unlessReset(limits.weekly, now),
    fableWeekly: unlessReset(limits.fableWeekly, now),
    monthly: unlessReset(limits.monthly, now)
  }
}
