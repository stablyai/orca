import { readAccountSwitchUsage } from './account-switch-usage'
import { previewAccountSwitch, type AccountSwitchPreview } from './account-switch-preview'
import { normalizeProviderAccountOrder } from './provider-account-order'
import type { HOST_SYSTEM_DEFAULT_USAGE_IDS } from './host-system-default-usage'
import {
  getObservedAccountUsage,
  type AccountUsageObservations
} from '../agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'

type PreviewAccount = {
  id: string
  host: boolean
  lastAuthenticatedAt: number
  signedOutAt?: number
  runsOnSystemDefault?: boolean
  needsSignIn?: boolean
}

export function previewManagedAccountSwitch({
  accounts,
  order,
  activeId,
  isPaused,
  cooldowns,
  observations,
  now,
  modelWindow,
  systemDefaultId
}: {
  accounts: readonly PreviewAccount[]
  order: readonly string[] | undefined
  activeId: string | null
  isPaused: (id: string) => boolean
  cooldowns: Readonly<Record<string, number>> | undefined
  observations: AccountUsageObservations<ProviderRateLimits>
  now: number
  modelWindow?: 'fableWeekly'
  systemDefaultId?: typeof HOST_SYSTEM_DEFAULT_USAGE_IDS.claude
}): AccountSwitchPreview {
  const ordered = normalizeProviderAccountOrder(accounts, order)
  const activeUsesSystemDefault =
    !activeId || accounts.some((a) => a.id === activeId && a.runsOnSystemDefault)
  return previewAccountSwitch(ordered, activeId, (account) => {
    const { id, lastAuthenticatedAt, signedOutAt } = account
    if (!account.host) {
      return 'wsl'
    }
    if (isPaused(id)) {
      return 'paused'
    }
    if (account.needsSignIn || (signedOutAt !== undefined && lastAuthenticatedAt <= signedOutAt)) {
      return 'signed-out'
    }
    if (account.runsOnSystemDefault && activeUsesSystemDefault) {
      return 'same-login'
    }
    const cooldownKey = account.runsOnSystemDefault ? systemDefaultId : id
    if (cooldownKey && (cooldowns?.[cooldownKey] ?? 0) > now) {
      return 'cooldown'
    }
    const latest = getObservedAccountUsage(observations, {
      accountId: account.runsOnSystemDefault ? null : id,
      runtime: 'host',
      wslDistro: null
    })
    const { reading, spent, signedOut, staleToken } = readAccountSwitchUsage(
      latest,
      lastAuthenticatedAt,
      modelWindow,
      now
    )
    if (spent) {
      return 'spent'
    }
    if (signedOut) {
      return 'signed-out'
    }
    if (staleToken) {
      return 'stale-token'
    }
    const quotaKnown =
      reading?.status === 'ok' &&
      [reading.session, reading.weekly, reading.monthly, modelWindow && reading[modelWindow]].some(
        (window) =>
          window && window.usedPercent < 100 && (window.resetsAt === null || window.resetsAt > now)
      )
    return { quotaKnown }
  })
}
