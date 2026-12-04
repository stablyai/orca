import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type {
  InactiveAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  getUsageWindowSections,
  hasUsageData
} from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../../shared/agent-accounts/host-system-default-usage'

type AccountProvider = 'claude' | 'codex'
type Roster = ProviderAccountsSnapshot[AccountProvider]

// Matches the existing rate-limit refresh freshness threshold.
export const SAVED_USAGE_STALE_MS = 30 * 60_000
export function hostUsageClockTimes(
  readings: readonly ProviderRateLimits[]
): (number | null | undefined)[] {
  return readings.flatMap((reading) => [
    ...getUsageWindowSections(reading).flatMap((section) =>
      section.window ? [section.window.resetsAt] : []
    ),
    (reading.rateLimitResetCredits?.availableCount ?? 0) > 0
      ? reading.rateLimitResetCredits?.nextExpiresAt
      : null,
    reading.updatedAt ? reading.updatedAt + SAVED_USAGE_STALE_MS : null
  ])
}

export type ProviderAccountRows = {
  roster: Roster
  inactiveAccounts: InactiveAccountUsage[]
  rosterKnown?: boolean
  usageTarget?: RateLimitRuntimeTarget
}

export type HostUsageRow = {
  key: string
  limits: ProviderRateLimits
  accountId: string | null
  accountLabel: string | null
  inactive: boolean
  lastUpdatedAt?: number | null
  snapshotState?: 'stale' | 'error' | 'unavailable' | null
}

function accountLabel(
  roster: Roster,
  accountId: string | null,
  allowDefault: boolean
): string | null {
  const account = accountId === null ? undefined : roster.accounts.find((a) => a.id === accountId)
  if (account) {
    return account.displayName?.trim() || account.email
  }
  if (accountId !== null || !allowDefault) {
    return null
  }
  return 'systemDefaultEmail' in roster
    ? (roster.systemDefaultEmail ?? null)
    : (('systemDefault' in roster ? roster.systemDefault?.email : null) ?? null)
}

function emptyReading(
  provider: AccountProvider,
  status: 'fetching' | 'unavailable'
): ProviderRateLimits {
  return { provider, session: null, weekly: null, updatedAt: 0, error: null, status }
}

function snapshotPresentation(
  provider: AccountProvider,
  reading: ProviderRateLimits | null,
  fetching: boolean,
  now: number
): Pick<HostUsageRow, 'limits' | 'lastUpdatedAt' | 'snapshotState'> {
  const updatedAt =
    reading?.updatedAt && Number.isFinite(reading.updatedAt) ? reading.updatedAt : null
  const failed = Boolean(reading && (reading.status === 'error' || reading.error))
  const stale = Boolean(
    reading &&
    hasUsageData(reading) &&
    (!updatedAt || now < updatedAt || now - updatedAt >= SAVED_USAGE_STALE_MS)
  )
  const unavailable = Boolean(reading && reading.status === 'unavailable' && hasUsageData(reading))
  const snapshotState = failed ? 'error' : unavailable ? 'unavailable' : stale ? 'stale' : null
  return {
    limits:
      reading && !snapshotState
        ? reading
        : emptyReading(provider, fetching ? 'fetching' : 'unavailable'),
    lastUpdatedAt: updatedAt,
    snapshotState
  }
}

/** Current readings are attributed only from their own metadata; saved rows come from the roster and cache. */
export function hostUsageRows(
  providers: ProviderRateLimits[],
  accounts: Partial<Record<AccountProvider, ProviderAccountRows>>,
  now = Date.now()
): HostUsageRow[] {
  const result: HostUsageRow[] = []
  const selected = new Map<AccountProvider, string | null>()
  for (const limits of providers) {
    const provider =
      limits.provider === 'claude' || limits.provider === 'codex' ? limits.provider : null
    const own = provider ? accounts[provider] : undefined
    const reading = limits.usageMetadata?.readingAccount
    const accountId = reading ? reading.accountId : null
    if (provider && reading) {
      selected.set(provider, accountId)
    }
    result.push({
      key: limits.provider,
      ...(provider
        ? snapshotPresentation(provider, limits, limits.status === 'fetching', now)
        : { limits }),
      accountId,
      accountLabel:
        own?.rosterKnown !== false && own && reading
          ? accountLabel(
              own.roster,
              accountId,
              reading.runtime === 'host' && own.usageTarget?.runtime !== 'wsl'
            )
          : null,
      inactive: Boolean(
        own && own.rosterKnown !== false && reading && own.roster.activeAccountId !== accountId
      )
    })
  }
  for (const provider of ['claude', 'codex'] as const) {
    const own = accounts[provider]
    if (!own) {
      continue
    }
    const defaultId = HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]
    const cache = new Map(own.inactiveAccounts.map((entry) => [entry.accountId, entry]))
    const ids = new Set([
      ...(own.rosterKnown === false ? [] : own.roster.accounts.map((account) => account.id)),
      ...own.inactiveAccounts.map((entry) => entry.accountId)
    ])
    for (const rawId of ids) {
      const accountId = rawId === defaultId ? null : rawId
      if (selected.has(provider) && selected.get(provider) === accountId) {
        continue
      }
      const entry = cache.get(rawId)
      const reading = entry?.rateLimits ?? null
      const presentation = snapshotPresentation(provider, reading, entry?.isFetching ?? false, now)
      result.push({
        key: `${provider}:${rawId}`,
        ...presentation,
        accountId,
        accountLabel:
          own.rosterKnown !== false
            ? accountLabel(
                own.roster,
                accountId,
                own.usageTarget?.runtime !== 'wsl' &&
                  reading?.usageMetadata?.readingAccount?.runtime !== 'wsl'
              )
            : null,
        inactive: own.rosterKnown === false || own.roster.activeAccountId !== accountId
      })
    }
  }
  const order = new Map(providers.map((provider, index) => [provider.provider, index]))
  return result.sort(
    (a, b) =>
      (order.get(a.limits.provider) ?? providers.length) -
      (order.get(b.limits.provider) ?? providers.length)
  )
}
