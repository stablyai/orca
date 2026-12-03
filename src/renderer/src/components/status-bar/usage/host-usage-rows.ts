import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type {
  InactiveAccountUsage,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../../shared/agent-accounts/host-system-default-usage'

type AccountProvider = 'claude' | 'codex'
type Roster = ProviderAccountsSnapshot[AccountProvider]

/** A host's roster for one provider and the last readings of its accounts that are not selected. */
export type ProviderAccountRows = { roster: Roster; inactiveAccounts: InactiveAccountUsage[] }

export type HostUsageRow = {
  key: string
  limits: ProviderRateLimits
  /** Saved account the reading belongs to; null is the host's System default login. */
  accountId: string | null
  accountLabel: string | null
  inactive: boolean
}

function accountLabel(roster: Roster, accountId: string | null): string | null {
  const account = accountId === null ? undefined : roster.accounts.find((a) => a.id === accountId)
  if (account) {
    return account.displayName?.trim() || account.email
  }
  return 'systemDefaultEmail' in roster
    ? (roster.systemDefaultEmail ?? null)
    : (('systemDefault' in roster ? roster.systemDefault?.email : null) ?? null)
}

/**
 * One row per account a host reads: each provider's current reading, then the last reading of
 * every other account the host keeps. A reading names its own account; hosts that predate that
 * field fall back to the roster's active account.
 */
export function hostUsageRows(
  providers: ProviderRateLimits[],
  accounts: Partial<Record<AccountProvider, ProviderAccountRows>>
): HostUsageRow[] {
  return providers.flatMap((limits) => {
    const provider =
      limits.provider === 'claude' || limits.provider === 'codex' ? limits.provider : null
    const own = provider ? accounts[provider] : undefined
    if (!provider || !own) {
      return [
        { key: limits.provider, limits, accountId: null, accountLabel: null, inactive: false }
      ]
    }
    const systemDefaultId = HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]
    const reading = limits.usageMetadata?.readingAccount
    const accountId = reading ? reading.accountId : own.roster.activeAccountId
    const others = own.inactiveAccounts.flatMap((entry) => {
      if (
        !entry.rateLimits ||
        !hasUsageData(entry.rateLimits) ||
        entry.accountId === (accountId ?? systemDefaultId)
      ) {
        return []
      }
      const id = entry.accountId === systemDefaultId ? null : entry.accountId
      return [
        {
          key: `${provider}:${entry.accountId}`,
          limits: entry.rateLimits,
          accountId: id,
          accountLabel: accountLabel(own.roster, id),
          inactive: true
        }
      ]
    })
    // Why: with only a System default login the provider name already says which account it is.
    const labelled = own.roster.accounts.length > 0 || others.length > 0
    return [
      {
        key: limits.provider,
        limits,
        accountId,
        accountLabel: labelled ? accountLabel(own.roster, accountId) : null,
        inactive: false
      },
      ...others
    ]
  })
}
