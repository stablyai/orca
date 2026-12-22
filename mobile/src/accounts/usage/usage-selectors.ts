// Keep shapes aligned with shared types/rate-limit-types without pulling Electron-coupled desktop graph into mobile.
import { formatResetCountdown } from '../../../../src/shared/agent-usage/rate-limits/rate-limit-reset-format'
import { hasWindowsOrPrepaidBalance } from '../../../../src/shared/agent-usage/display/usage-provider-windows'
import { usageResetTimes } from '../../../../src/shared/agent-usage/rate-limits/without-reset-windows'
import { hostSystemDefaultUsageId } from '../../../../src/shared/agent-accounts/host-system-default-usage'
import {
  getObservedAccountUsage,
  indexAccountUsageObservations
} from '../../../../src/shared/agent-usage/rate-limits/account-usage-observations'
import {
  ProviderRateLimitsSchema,
  type AccountsSnapshot,
  type InactiveAccountUsage,
  type ProviderRateLimits,
  type RateLimitWindow
} from '../accounts-snapshot'

export type ProviderKey = 'claude' | 'codex'

export type UsageBarState = {
  usedPercent: number | null
  unavailable: boolean
  loading: boolean
}

export function getActiveProviderRateLimits(
  snapshot: AccountsSnapshot,
  provider: ProviderKey
): ProviderRateLimits | null {
  return provider === 'claude' ? snapshot.rateLimits.claude : snapshot.rateLimits.codex
}

export function getInactiveProviderUsage(
  snapshot: AccountsSnapshot,
  provider: ProviderKey,
  accountId: string
): InactiveAccountUsage | null {
  const list =
    provider === 'claude'
      ? snapshot.rateLimits.inactiveClaudeAccounts
      : snapshot.rateLimits.inactiveCodexAccounts
  return list.find((u) => u.accountId === accountId) ?? null
}

function unstampedUsage(limits: ProviderRateLimits | null | undefined): ProviderRateLimits | null {
  const metadata = limits?.usageMetadata
  if (
    metadata &&
    ('readingAccount' in metadata ||
      'attemptedAccount' in metadata ||
      'authFailureAccount' in metadata)
  ) {
    return null
  }
  return limits ?? null
}

type UsageAccount = {
  id: string
  managedAuthRuntime?: 'host' | 'wsl'
  managedHomeRuntime?: 'host' | 'wsl'
  wslDistro?: string | null
}

type AccountUsageReadings = (account: UsageAccount | null) => ProviderRateLimits | null

/** Each account's usage from the readings that name it, never from which account is selected:
 *  the selection can change while a fetch is in flight. `account` null is System default. */
export function getAccountUsageReadings(
  snapshot: AccountsSnapshot,
  provider: ProviderKey
): AccountUsageReadings {
  const active = getActiveProviderRateLimits(snapshot, provider)
  const observations = indexAccountUsageObservations(
    active,
    provider === 'claude'
      ? snapshot.rateLimits.inactiveClaudeAccounts
      : snapshot.rateLimits.inactiveCodexAccounts
  )
  const target =
    provider === 'claude' ? snapshot.rateLimits.claudeTarget : snapshot.rateLimits.codexTarget
  const activeSlot =
    active?.usageMetadata?.readingAccount ?? active?.usageMetadata?.attemptedAccount
  // An unnamed WSL target reads the default distro, which its own reading names.
  const targetDistro =
    target.runtime === 'wsl' ? (target.wslDistro ?? activeSlot?.wslDistro ?? null) : null
  // A host that predates the stamp reads only System default while it has no saved accounts.
  const unstampedSystemDefault =
    snapshot[provider].accounts.length === 0 ? unstampedUsage(active) : null
  return (account) =>
    account
      ? // Saved accounts are read in their own runtime's login, whichever target is shown.
        getObservedAccountUsage(observations, {
          accountId: account.id,
          runtime: account.managedHomeRuntime ?? account.managedAuthRuntime ?? 'host',
          wslDistro: account.wslDistro ?? null
        })
      : (unstampedSystemDefault ??
        getObservedAccountUsage(observations, {
          accountId: null,
          runtime: target.runtime,
          wslDistro: targetDistro
        }))
}

/** System default usage, including legacy readings that identify the login without a stamp. */
export function getSystemDefaultProviderUsage(
  snapshot: AccountsSnapshot,
  provider: ProviderKey,
  activeAccountId: string | null,
  readingFor: AccountUsageReadings = getAccountUsageReadings(snapshot, provider)
): { limits: ProviderRateLimits | null; isFetching: boolean } {
  const limits = readingFor(null)
  const target =
    provider === 'claude' ? snapshot.rateLimits.claudeTarget : snapshot.rateLimits.codexTarget
  const active = getActiveProviderRateLimits(snapshot, provider)
  // Older Claude hosts name the native login even when a saved account shares it.
  const legacyActive =
    provider === 'claude' &&
    target.runtime === 'host' &&
    active?.usageMetadata?.authProvenance === 'system'
      ? unstampedUsage(active)
      : null
  if (activeAccountId === null) {
    return { limits: limits ?? legacyActive, isFetching: active?.status === 'fetching' }
  }
  // The reserved entry identifies the native System default login even on older hosts.
  const usageId = hostSystemDefaultUsageId(provider, target)
  const entry = usageId ? getInactiveProviderUsage(snapshot, provider, usageId) : null
  const legacyCached = unstampedUsage(entry?.rateLimits)
  const legacy =
    legacyActive && (!legacyCached || legacyActive.updatedAt >= legacyCached.updatedAt)
      ? legacyActive
      : legacyCached
  return {
    limits: limits ?? legacy,
    isFetching: entry?.isFetching === true
  }
}

// System-default logins still fetch quota without managed accounts. Show successful provider or any window data; empty unavailable/error means no credentials.
export function hasActiveProviderUsage(limits: ProviderRateLimits | null): boolean {
  return limits !== null && (hasWindowsOrPrepaidBalance(limits) || limits.status === 'ok')
}

// Determine availability per window because transient provider errors retain successful window data.
export function getUsageBarState(
  limits: ProviderRateLimits | null,
  window: RateLimitWindow | null,
  isFetchingOverride?: boolean
): UsageBarState {
  const fetching =
    isFetchingOverride ?? (limits?.status === 'fetching' || limits?.status === 'idle')
  return {
    usedPercent: window?.usedPercent ?? null,
    unavailable: window == null && !fetching,
    loading: fetching && window == null
  }
}

// Use desktop formatResetCountdown copy with injectable now; return null without reset timestamp to retain bars-only UI.
export function getWindowResetLabel(window: RateLimitWindow | null, now: number): string | null {
  if (window?.resetsAt == null) {
    return null
  }
  return formatResetCountdown(window.resetsAt - now)
}

function isUnsupportedUsageNotice(limits: ProviderRateLimits): boolean {
  return (
    limits.status === 'unavailable' &&
    Boolean(limits.error) &&
    limits.usageMetadata?.unsupportedUsage === true
  )
}

/** Every other provider the host reports usage for, in the host's order; Claude and Codex have their own sections. */
export function getOtherUsageProviders(snapshot: AccountsSnapshot): ProviderRateLimits[] {
  const providers: ProviderRateLimits[] = []
  const seen = new Set<string>(['claude', 'codex'])
  for (const [slot, value] of Object.entries(snapshot.rateLimits)) {
    if (slot === 'claude' || slot === 'codex') {
      continue
    }
    const parsed = ProviderRateLimitsSchema.safeParse(value)
    // Hidden or signed-out providers come back idle or unavailable with no windows; keep explicit signed-in unsupported-usage notices.
    if (
      parsed.success &&
      !seen.has(parsed.data.provider) &&
      (hasWindowsOrPrepaidBalance(parsed.data) ||
        parsed.data.status === 'error' ||
        isUnsupportedUsageNotice(parsed.data))
    ) {
      seen.add(parsed.data.provider)
      providers.push(parsed.data)
    }
  }
  return providers
}

/** Every usage reset in the snapshot, so a list's clock can wake as each one passes. */
export function getUsageResetTimes(
  snapshot: AccountsSnapshot | null
): (number | null | undefined)[] {
  if (!snapshot) {
    return []
  }
  const { rateLimits } = snapshot
  return [
    rateLimits.claude,
    rateLimits.codex,
    ...getOtherUsageProviders(snapshot),
    ...[
      ...rateLimits.inactiveClaudeAccounts,
      ...rateLimits.inactiveCodexAccounts,
      ...(rateLimits.antigravityAccounts ?? [])
    ].map((account) => account.rateLimits)
  ].flatMap((limits) => (limits ? usageResetTimes(limits) : []))
}

// Show provider with managed accounts or active system-default quota; management is not required for usage UI.
export function hasRenderableUsage(snapshot: AccountsSnapshot, provider: ProviderKey): boolean {
  const accounts = provider === 'claude' ? snapshot.claude.accounts : snapshot.codex.accounts
  if (accounts.length > 0) {
    return true
  }
  return hasActiveProviderUsage(getActiveProviderRateLimits(snapshot, provider))
}
