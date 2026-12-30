import { snapshotPresentation } from './host-usage-snapshot'
export { hostUsageClockTimes } from './host-usage-snapshot'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type {
  InactiveAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '#shared/agent-accounts/host-system-default-usage'
import { matchesRuntime } from './host-usage-runtime-match'
import { scopeAccountRows } from './host-usage-account-scope'

type AccountProvider = 'claude' | 'codex'
type Roster = ProviderAccountsSnapshot[AccountProvider]

export type ProviderAccountRows<P extends AccountProvider = AccountProvider> = {
  roster: ProviderAccountsSnapshot[P]
  inactiveAccounts: InactiveAccountUsage[]
  rosterKnown?: boolean
  usageTarget?: RateLimitRuntimeTarget
  /** A stamped live read can name the desktop's default WSL distro. */
  verifiedDistro?: string
  /** Where the live reading was fetched, when that can differ from usageTarget. */
  liveTarget?: RateLimitRuntimeTarget
}

export type HostUsageRow = {
  key: string
  limits: ProviderRateLimits
  accountId: string | null
  accountLabel: string | null
  inactive: boolean
  /** A stamped distro alone does not pin the switcher's account selection. */
  pinnedWslDistro?: string
  selectionUnknown?: boolean
  lastUpdatedAt?: number | null
  resetReading?: ProviderRateLimits | null
  creditsExpired?: boolean
  snapshotState?: 'stale' | 'error' | 'unavailable' | 'reset' | null
  /** The selected account's usage is read from another runtime, so this host has no reading for it. */
  usageElsewhere?: boolean
  /** A paired Windows desktop's native cache alongside its live WSL rows. */
  nativeSnapshot?: boolean
}

function accountLabel(
  roster: Roster,
  accountId: string | null,
  allowDefault: boolean,
  scopedIds: ReadonlySet<string>
): string | null {
  const account =
    accountId === null || !scopedIds.has(accountId)
      ? undefined
      : roster.accounts.find((a) => a.id === accountId)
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

type HostAccounts = { claude?: ProviderAccountRows<'claude'>; codex?: ProviderAccountRows<'codex'> }

export function pairedNativeUsageRows(accounts: HostAccounts, now: number): HostUsageRow[] {
  const native: HostAccounts = {}
  const usageTarget = { runtime: 'host' as const, wslDistro: null }
  if (accounts.claude?.usageTarget?.runtime === 'wsl' && accounts.claude.rosterKnown) {
    native.claude = { ...accounts.claude, usageTarget }
  }
  if (accounts.codex?.usageTarget?.runtime === 'wsl' && accounts.codex.rosterKnown) {
    native.codex = { ...accounts.codex, usageTarget }
  }
  if (!native.claude && !native.codex) {
    return []
  }
  return hostUsageRows([], native, now)
    .filter((row) => row.limits.usageMetadata?.readingAccount?.runtime === 'host')
    .map((row) => ({ ...row, key: `host:${row.key}`, nativeSnapshot: true }))
}

export function hostUsageRows(
  providers: ProviderRateLimits[],
  accounts: HostAccounts,
  now = Date.now()
): HostUsageRow[] {
  const result: HostUsageRow[] = []
  const selected = new Map<AccountProvider, string | null>()
  const liveElsewhere = new Set<AccountProvider>()
  const scoped = {
    ...(accounts.claude
      ? { claude: scopeAccountRows({ ...accounts.claude, provider: 'claude' }, providers) }
      : {}),
    ...(accounts.codex
      ? { codex: scopeAccountRows({ ...accounts.codex, provider: 'codex' }, providers) }
      : {})
  }
  for (const limits of providers) {
    const provider =
      limits.provider === 'claude' || limits.provider === 'codex' ? limits.provider : null
    const own = provider ? scoped[provider] : undefined
    // Why: a reading fetched for another runtime belongs to that runtime's section, not this one.
    if (provider && own?.liveTarget && !matchesRuntime(own.target, own.liveTarget)) {
      liveElsewhere.add(provider)
      continue
    }
    const readingAccount = limits.usageMetadata?.readingAccount
    const attempt = limits.usageMetadata?.attemptedAccount
    // Why: a first failed read names no reading account, but the attempt still ties the failure to this row.
    const failedAttempt =
      !readingAccount &&
      (limits.status === 'error' || Boolean(limits.error)) &&
      attempt &&
      attempt.accountId === own?.activeId &&
      provider &&
      own &&
      matchesRuntime(own.target, attempt)
        ? attempt
        : undefined
    const reading = readingAccount ?? failedAttempt
    const knownOtherOwner = Boolean(
      own &&
      reading?.accountId &&
      own.rosterKnown !== false &&
      own.roster.accounts.some((account) => account.id === reading.accountId) &&
      !own.scopedIds.has(reading.accountId) &&
      (own.target.runtime === 'host' || own.target.wslDistro)
    )
    const mismatched = Boolean(
      provider &&
      own?.usageTarget &&
      !limits.usageMetadata?.ownerNotSetUp &&
      !limits.usageMetadata?.unverifiableOwner &&
      ((own.usageTarget.runtime === 'wsl' && !reading?.wslDistro) ||
        (reading && (!matchesRuntime(own.target, reading) || knownOtherOwner)))
    )
    const accountId = reading && !mismatched ? reading.accountId : null
    if (provider && reading && !mismatched) {
      selected.set(provider, accountId)
    }
    result.push({
      key: limits.provider,
      ...snapshotPresentation(
        limits.provider,
        mismatched ? null : limits,
        limits.status === 'fetching',
        now,
        provider !== null
      ),
      accountId,
      pinnedWslDistro:
        own?.usageTarget?.runtime === 'wsl' &&
        own.usageTarget.wslDistro?.trim() &&
        reading &&
        !mismatched &&
        own.activeId === accountId
          ? own.usageTarget.wslDistro
          : undefined,
      accountLabel:
        own?.rosterKnown !== false && own && reading && !mismatched
          ? accountLabel(
              own.roster,
              accountId,
              reading.runtime === 'host' && own.usageTarget?.runtime !== 'wsl',
              own.scopedIds
            )
          : null,
      selectionUnknown: Boolean(
        own && (!reading || mismatched || own.rosterKnown === false || own.activeId === undefined)
      ),
      inactive: Boolean(
        own &&
        (!reading ||
          mismatched ||
          own.rosterKnown === false ||
          own.activeId === undefined ||
          own.activeId !== accountId)
      )
    })
  }
  for (const provider of ['claude', 'codex'] as const) {
    const own = scoped[provider]
    if (!own) {
      continue
    }
    const cache = new Map(own.inactiveAccounts.map((entry) => [entry.accountId, entry]))
    // Why: with no live reading here, a selected system default still needs its row.
    const selectedDefault =
      liveElsewhere.has(provider) && own.activeId === null && own.target.runtime === 'host'
        ? [HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]]
        : []
    const ids = new Set([
      ...(own.rosterKnown === false
        ? []
        : own.roster.accounts
            .filter((account) => own.scopedIds.has(account.id))
            .map((account) => account.id)),
      ...own.inactiveAccounts.map((entry) => entry.accountId),
      ...selectedDefault
    ])
    for (const rawId of ids) {
      const accountId = rawId === HOST_SYSTEM_DEFAULT_USAGE_IDS[provider] ? null : rawId
      if (selected.has(provider) && selected.get(provider) === accountId) {
        continue
      }
      const entry = cache.get(rawId)
      const reading = entry?.rateLimits ?? null
      const presentation = snapshotPresentation(provider, reading, entry?.isFetching ?? false, now)
      result.push({
        key: `${provider}:${rawId}`,
        ...presentation,
        usageElsewhere: liveElsewhere.has(provider) && !reading && own.activeId === accountId,
        accountId,
        accountLabel:
          own.rosterKnown !== false
            ? accountLabel(
                own.roster,
                accountId,
                own.usageTarget?.runtime !== 'wsl' &&
                  reading?.usageMetadata?.readingAccount?.runtime !== 'wsl',
                own.scopedIds
              )
            : null,
        selectionUnknown: own.rosterKnown === false || own.activeId === undefined,
        inactive:
          own.rosterKnown === false || own.activeId === undefined || own.activeId !== accountId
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
