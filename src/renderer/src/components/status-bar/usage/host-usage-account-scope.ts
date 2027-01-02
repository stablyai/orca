import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '#shared/agent-accounts/host-system-default-usage'
import {
  getClaudeStatusAccountsForTarget,
  getClaudeStatusActiveId,
  normalizeClaudeStatusRuntimeTarget
} from '../accounts/status-bar-claude-accounts'
import {
  getCodexStatusAccountsForTarget,
  getCodexStatusSelection,
  normalizeCodexStatusRuntimeTarget
} from '../accounts/status-bar-codex-accounts'
import { toCodexStatusRuntimeTarget } from '../accounts/status-bar-runtime-targets'
import { matchesRuntime, stampedUsageDistro } from './host-usage-runtime-match'
import type { ProviderAccountRows } from './host-usage-rows'

/** One provider's roster, cached readings and selection, narrowed to the runtime its section reads. */
export function scopeAccountRows(
  own:
    | ({ provider: 'claude' } & ProviderAccountRows<'claude'>)
    | ({ provider: 'codex' } & ProviderAccountRows<'codex'>),
  providers: readonly ProviderRateLimits[]
): ProviderAccountRows & {
  activeId: string | null | undefined
  scopedIds: Set<string>
  target: RateLimitRuntimeTarget
} {
  const rawTarget = toCodexStatusRuntimeTarget(own.usageTarget)
  if (rawTarget.runtime === 'wsl' && !rawTarget.wslDistro) {
    // A paired Windows desktop can also resolve its default distro without pinning the target.
    rawTarget.wslDistro =
      own.verifiedDistro ?? stampedUsageDistro(providers.find((p) => p.provider === own.provider))
  }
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
          : getCodexStatusSelection(own.roster, target)
  const scopedIds = new Set(scopedAccounts.map((account) => account.id))
  const allIds = new Set(own.roster.accounts.map((account) => account.id))
  const inactiveAccounts = own.inactiveAccounts.filter((entry) => {
    if (
      entry.accountId === HOST_SYSTEM_DEFAULT_USAGE_IDS[own.provider] &&
      target.runtime !== 'host'
    ) {
      return false
    }
    const metadata = entry.rateLimits?.usageMetadata
    if (metadata?.unverifiableOwner) {
      return false
    }
    const reading = metadata?.readingAccount
    const needsStamp = target.runtime === 'wsl' || own.liveTarget?.runtime === 'wsl'
    if (needsStamp && entry.rateLimits && !reading) {
      const attempt = entry.rateLimits.usageMetadata?.attemptedAccount
      if (
        !(entry.rateLimits.status === 'error' || entry.rateLimits.error) ||
        !attempt ||
        (attempt.accountId ?? HOST_SYSTEM_DEFAULT_USAGE_IDS[own.provider]) !== entry.accountId ||
        !matchesRuntime(target, attempt)
      ) {
        return false
      }
    }
    if (reading && own.usageTarget) {
      if (!matchesRuntime(target, reading)) {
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
