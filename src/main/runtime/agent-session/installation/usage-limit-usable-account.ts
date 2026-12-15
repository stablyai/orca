import { recoveryModelWindow } from '../../../providers/accounts/recovery-model-window'
import type { RuntimeAccountController } from '../environment/runtime-account-controller'
import { switchDestinationBlock } from '../../../../shared/agent-accounts/switch-destination'
import { readPausedAccountIds } from '../../../../shared/settings/paused-accounts'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-account-switch'
import { agyCooldownKey, agyQuotaGroup } from '../../../antigravity/agy-quota-group'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../shared/agent-accounts/host-system-default-usage'
import { getManagedAccountDisplayName } from '../../../../shared/agent-accounts/managed-account-display-names'
import { subscriptionSpentUntil } from '../../../../shared/agent-accounts/next-account-in-order'
import { getObservedAccountUsage } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { hostSelectionId } from '../../../providers/accounts/host-account-mutation-queue'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../../rate-limits/service/service-types'

export type UsableAccountSettings = Partial<
  Pick<
    GlobalSettings,
    | 'activeClaudeManagedAccountId'
    | 'activeClaudeManagedAccountIdsByRuntime'
    | 'activeCodexManagedAccountId'
    | 'activeCodexManagedAccountIdsByRuntime'
    | 'claudeManagedAccounts'
    | 'codexManagedAccounts'
    | 'managedAccountDisplayNames'
    | 'accountCooldowns'
  >
>

/** Undefined when usable, null when known spent with no reset, or the reset/cooldown timestamp. */
export function accountCoolingDownOrSpent(
  accountId: string | null,
  cooldownKey: string,
  cooldowns: Readonly<Record<string, number>> | undefined,
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined,
  now: number,
  freshness?: { staleAt: number },
  lastAuthenticatedAt?: number,
  model?: string
): number | null | undefined {
  const cd = cooldowns?.[cooldownKey]
  let until: number | undefined =
    cd !== undefined && Number.isFinite(cd) && cd > now ? cd : undefined
  const reading =
    observations &&
    getObservedAccountUsage(observations, { accountId, runtime: 'host', wslDistro: null })
  const fresh = reading && now - reading.updatedAt <= STALE_THRESHOLD_MS
  if (
    reading &&
    (fresh || (lastAuthenticatedAt !== undefined && reading.updatedAt >= lastAuthenticatedAt))
  ) {
    if (fresh && freshness) {
      freshness.staleAt = Math.min(freshness.staleAt, reading.updatedAt + STALE_THRESHOLD_MS)
    }
    const spent = subscriptionSpentUntil(reading, recoveryModelWindow(model), now)
    if (spent === null) {
      return until ?? null
    }
    if (typeof spent === 'number' && Number.isFinite(spent) && spent > now) {
      until = until === undefined ? spent : Math.max(until, spent)
    }
  }
  return until
}

/** Selected host account id for Claude/Codex, so same-home account switches compare by id. */
export function claudeCodexLaunchAccountId(
  record: Pick<AgentSessionRecord, 'provider' | 'location'>,
  settings: UsableAccountSettings,
  claudeFollowsSelection = getClaudeProfileRouter() !== undefined
): string | undefined {
  const { provider } = record
  if (
    (provider !== 'claude' && provider !== 'codex') ||
    record.location.wslDistro !== null ||
    (provider === 'claude' && !claudeFollowsSelection)
  ) {
    return undefined
  }
  return hostSelectionId(provider, settings) ?? HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]
}

/** Prefer the recorded launch over a later selection, even for a spent account. */
export function claudeCodexLaunchedAccountLabel(
  record: Pick<AgentSessionRecord, 'provider' | 'location' | 'launchedAccount'>,
  settings: UsableAccountSettings
): { label: string } | null {
  const { provider } = record
  if ((provider !== 'claude' && provider !== 'codex') || record.location.wslDistro !== null) {
    return null
  }
  const launchedId = record.launchedAccount?.accountId ?? hostSelectionId(provider, settings)
  const accounts =
    (provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts) ?? []
  const account = accounts.find((a) => a.id === launchedId)
  if (!account) {
    return null
  }
  const label =
    getManagedAccountDisplayName(settings.managedAccountDisplayNames, provider, account.id) ??
    account.email
  return label ? { label } : null
}

/** Label of the Claude/Codex account a host chat would start on now when settings and cached usage
 *  show it usable; null when known signed out, cooling down, spent, or unsupported. */
export function claudeCodexUsableStartAccount(
  record: Pick<AgentSessionRecord, 'provider' | 'location' | 'options'>,
  settings: UsableAccountSettings,
  rateLimits: Partial<Pick<RateLimitService, 'cachedAccountUsage'>> | null | undefined,
  now = Date.now()
): { label: string } | null {
  const { provider } = record
  if ((provider !== 'claude' && provider !== 'codex') || record.location.wslDistro !== null) {
    return null
  }
  const activeId = hostSelectionId(provider, settings)
  const accounts =
    (provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts) ?? []
  const account = activeId !== null ? accounts.find((a) => a.id === activeId) : undefined
  if (
    account &&
    account.signedOutAt !== undefined &&
    account.lastAuthenticatedAt <= account.signedOutAt
  ) {
    return null
  }
  const cooldownKey = activeId ?? HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]
  const observations = rateLimits?.cachedAccountUsage?.(provider)
  if (
    accountCoolingDownOrSpent(
      activeId,
      cooldownKey,
      settings.accountCooldowns?.[provider],
      observations,
      now,
      undefined,
      account?.lastAuthenticatedAt,
      record.options?.model
    ) !== undefined
  ) {
    return null
  }
  const label = account
    ? (getManagedAccountDisplayName(settings.managedAccountDisplayNames, provider, account.id) ??
      account.email)
    : ''
  return { label }
}

/** When automatic switching is on and every other switchable account for `provider` is cooling down,
 *  returns the earliest cooldown end (> now); otherwise undefined. */
export function earliestOtherCoolingDownAccountResetAt(
  provider: string,
  settings: Partial<AccountSwitchSettings>,
  now: number,
  rateLimits?: Pick<RateLimitService, 'cachedAccountUsage' | 'cachedAntigravityAccounts'> | null,
  model?: string,
  freshness?: { staleAt: number }
): number | undefined {
  if (settings.automaticAccountSwitching !== true) {
    return undefined
  }
  const minUntil = <T>(items: readonly T[], resetFor: (item: T) => number | undefined) => {
    let earliest = items.length ? Number.POSITIVE_INFINITY : 0
    for (const item of items) {
      const until = resetFor(item)
      if (until === undefined) {
        return undefined
      }
      earliest = Math.min(earliest, until)
    }
    return earliest > 0 && Number.isFinite(earliest) ? earliest : undefined
  }
  if (provider === 'claude' || provider === 'codex') {
    const activeId = hostSelectionId(provider, settings)
    const paused = readPausedAccountIds(settings, provider)
    const others = (
      (provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts) ?? []
    ).filter((a) => a.id !== activeId && !switchDestinationBlock(a, paused))
    const cooldowns = settings.accountCooldowns?.[provider]
    const observations = rateLimits?.cachedAccountUsage(provider)
    return minUntil(others, (account) => {
      const until = accountCoolingDownOrSpent(
        account.id,
        account.id,
        cooldowns,
        observations,
        now,
        freshness,
        account.lastAuthenticatedAt
      )
      return typeof until === 'number' ? until : undefined
    })
  }
  if (provider === 'antigravity') {
    const accounts = rateLimits?.cachedAntigravityAccounts()
    if (!accounts || accounts.length < 2) {
      return undefined
    }
    const paused = readPausedAccountIds(settings, 'antigravity')
    const others = accounts.filter(
      (a) => !(a.selected ?? a.active) && !switchDestinationBlock({ id: a.accountId }, paused)
    )
    const group = agyQuotaGroup(model)
    const cooldowns = settings.accountCooldowns?.antigravity
    return minUntil(others, (account) => {
      const groups =
        group === 'all' ? (['all', 'gemini', '3p'] as const) : (['all', group] as const)
      const until = groups.reduce((max, g) => {
        const v = cooldowns?.[agyCooldownKey(account.accountId, g)]
        return v !== undefined && Number.isFinite(v) && v > now ? Math.max(max, v) : max
      }, 0)
      return until > 0 ? until : undefined
    })
  }
  return undefined
}

export function activeCooldownStateKey(
  witness: string,
  cooldowns: Readonly<Record<string, number>> | undefined,
  now: number,
  extra = ''
): string {
  const active = Object.entries(cooldowns ?? {})
    .filter(([, until]) => Number.isFinite(until) && until > now)
    .map(([key]) => key)
    .sort()
    .join(',')
  return `${witness}:${active}${extra}`
}

export function readCodexLaunchHome(
  codex: ReturnType<RuntimeAccountController['hostAccountSelection']>
): string | null | undefined {
  try {
    return codex && 'runtimeHomeService' in codex
      ? codex.runtimeHomeService.resolveHostCodexHomePathForLaunchReadOnly()
      : undefined
  } catch {
    return undefined
  }
}
