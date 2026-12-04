import { snapshotPresentation } from './host-usage-snapshot'
export { hostUsageClockTimes, SAVED_USAGE_STALE_MS } from './host-usage-snapshot'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type {
  InactiveAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  UsageReadingAccount
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../../shared/agent-accounts/host-system-default-usage'
import {
  getClaudeStatusAccountsForTarget,
  getClaudeStatusActiveId,
  normalizeClaudeStatusRuntimeTarget
} from '../accounts/status-bar-claude-accounts'
import {
  getCodexStatusAccountsForTarget,
  getCodexStatusActiveId,
  normalizeCodexStatusRuntimeTarget
} from '../accounts/status-bar-codex-accounts'
import {
  getCodexStatusWslKey,
  toCodexStatusRuntimeTarget
} from '../accounts/status-bar-runtime-targets'
import { claudeAccountDistroKey } from '../../../../../shared/claude-account-identity'

type AccountProvider = 'claude' | 'codex'
type Roster = ProviderAccountsSnapshot[AccountProvider]

export type ProviderAccountRows<P extends AccountProvider = AccountProvider> = {
  roster: ProviderAccountsSnapshot[P]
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
  selectionUnknown?: boolean
  lastUpdatedAt?: number | null
  resetReading?: ProviderRateLimits | null
  creditsExpired?: boolean
  snapshotState?: 'stale' | 'error' | 'unavailable' | 'reset' | null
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

function matchesRuntime(
  provider: AccountProvider,
  target: RateLimitRuntimeTarget,
  reading: UsageReadingAccount
): boolean {
  if (reading.runtime !== target.runtime) {
    return false
  }
  if (target.runtime === 'host') {
    return true
  }
  if (!reading.wslDistro || !target.wslDistro) {
    return true
  }
  return provider === 'claude'
    ? claudeAccountDistroKey(reading.wslDistro) === claudeAccountDistroKey(target.wslDistro)
    : getCodexStatusWslKey(reading.wslDistro).toLowerCase() ===
        getCodexStatusWslKey(target.wslDistro).toLowerCase()
}

function scopeAccountRows(
  own:
    | ({ provider: 'claude' } & ProviderAccountRows<'claude'>)
    | ({ provider: 'codex' } & ProviderAccountRows<'codex'>)
): ProviderAccountRows & {
  activeId: string | null | undefined
  scopedIds: Set<string>
  target: RateLimitRuntimeTarget
} {
  const rawTarget = toCodexStatusRuntimeTarget(own.usageTarget)
  const wslSelection = own.roster.activeAccountIdsByRuntime?.wsl
  const hasDefaultSelection =
    rawTarget.runtime === 'wsl' &&
    !rawTarget.wslDistro &&
    Object.hasOwn(wslSelection ?? {}, '__default__')
  const target = hasDefaultSelection
    ? rawTarget
    : own.provider === 'claude'
      ? normalizeClaudeStatusRuntimeTarget(own.roster, rawTarget)
      : normalizeCodexStatusRuntimeTarget(own.roster, rawTarget)
  const scopedAccounts =
    own.provider === 'claude'
      ? getClaudeStatusAccountsForTarget(own.roster, target)
      : getCodexStatusAccountsForTarget(own.roster, target)
  const namedDistros = new Set([
    ...own.roster.accounts
      .filter((account) =>
        own.provider === 'claude'
          ? 'managedAuthRuntime' in account && account.managedAuthRuntime === 'wsl'
          : 'managedHomeRuntime' in account && account.managedHomeRuntime === 'wsl'
      )
      .map((account) => account.wslDistro?.trim().toLowerCase())
      .filter((name): name is string => Boolean(name)),
    ...Object.keys(own.roster.activeAccountIdsByRuntime?.wsl ?? {})
      .filter((name) => name !== '__default__')
      .map((name) => name.trim().toLowerCase())
  ])
  const ambiguousTarget =
    rawTarget.runtime === 'wsl' &&
    !rawTarget.wslDistro &&
    !hasDefaultSelection &&
    !target.wslDistro &&
    namedDistros.size > 1
  const ambiguousCodex =
    own.provider === 'codex' && target.runtime === 'wsl' && target.wslDistro
      ? new Set(
          Object.entries(own.roster.activeAccountIdsByRuntime?.wsl ?? {})
            .filter(([key]) => key.toLowerCase() === target.wslDistro?.toLowerCase())
            .map(([, id]) => id)
        ).size > 1
      : false
  const activeId =
    ambiguousTarget || ambiguousCodex
      ? undefined
      : hasDefaultSelection
        ? (wslSelection?.__default__ ?? null)
        : own.provider === 'claude'
          ? getClaudeStatusActiveId(own.roster, target)
          : getCodexStatusActiveId(own.roster, target)
  const scopedIds = new Set(scopedAccounts.map((account) => account.id))
  const allIds = new Set(own.roster.accounts.map((account) => account.id))
  const inactiveAccounts = own.inactiveAccounts.filter((entry) => {
    if (
      entry.accountId === HOST_SYSTEM_DEFAULT_USAGE_IDS[own.provider] &&
      target.runtime !== 'host'
    ) {
      return false
    }
    const reading = entry.rateLimits?.usageMetadata?.readingAccount
    if (reading && own.usageTarget) {
      if (!matchesRuntime(own.provider, target, reading)) {
        return false
      }
      if (
        reading.accountId !==
        (entry.accountId === HOST_SYSTEM_DEFAULT_USAGE_IDS[own.provider] ? null : entry.accountId)
      ) {
        return false
      }
    }
    if (allIds.has(entry.accountId)) {
      return scopedIds.has(entry.accountId)
    }
    if (
      target.runtime === 'host' &&
      entry.accountId === HOST_SYSTEM_DEFAULT_USAGE_IDS[own.provider]
    ) {
      return true
    }
    return !own.usageTarget || !!reading
  })
  return {
    ...own,
    inactiveAccounts,
    target,
    scopedIds,
    activeId
  }
}

export function hostUsageRows(
  providers: ProviderRateLimits[],
  accounts: { claude?: ProviderAccountRows<'claude'>; codex?: ProviderAccountRows<'codex'> },
  now = Date.now()
): HostUsageRow[] {
  const result: HostUsageRow[] = []
  const selected = new Map<AccountProvider, string | null>()
  const scoped = {
    ...(accounts.claude
      ? { claude: scopeAccountRows({ ...accounts.claude, provider: 'claude' }) }
      : {}),
    ...(accounts.codex ? { codex: scopeAccountRows({ ...accounts.codex, provider: 'codex' }) } : {})
  }
  for (const limits of providers) {
    const provider =
      limits.provider === 'claude' || limits.provider === 'codex' ? limits.provider : null
    const own = provider ? scoped[provider] : undefined
    const reading = limits.usageMetadata?.readingAccount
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
      reading &&
      (!matchesRuntime(provider, own.target, reading) || knownOtherOwner)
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
        own && (!reading || own.rosterKnown === false || own.activeId === undefined)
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
    const ids = new Set([
      ...(own.rosterKnown === false
        ? []
        : own.roster.accounts
            .filter((account) => own.scopedIds.has(account.id))
            .map((account) => account.id)),
      ...own.inactiveAccounts.map((entry) => entry.accountId)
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
