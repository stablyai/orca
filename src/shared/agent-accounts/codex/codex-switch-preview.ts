import { isHostCodexSwitchAccount, readAccountSwitchUsage } from '../account-switch-usage'
import { accountsAfterInOrder } from '../next-account-in-order'
import { normalizeProviderAccountOrder } from '../provider-account-order'
import type { CodexManagedAccount } from '../managed-account-types'
import {
  getObservedAccountUsage,
  type AccountUsageObservations
} from '../../agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../agent-usage/rate-limits/rate-limit-types'

export type CodexSwitchSkipReason =
  | 'wsl'
  | 'paused'
  | 'signed-out'
  | 'cooldown'
  | 'spent'
  | 'stale-token'

type PreviewAccount = Pick<
  CodexManagedAccount,
  'id' | 'managedHomeRuntime' | 'managedHomePath' | 'lastAuthenticatedAt' | 'signedOutAt'
>

export function previewCodexAccountSwitch({
  accounts,
  order,
  activeId,
  isPaused,
  cooldowns,
  observations,
  now
}: {
  accounts: readonly PreviewAccount[]
  order: readonly string[] | undefined
  activeId: string | null
  isPaused: (id: string) => boolean
  cooldowns: Readonly<Record<string, number>> | undefined
  observations: AccountUsageObservations<ProviderRateLimits>
  now: number
}): {
  next: { id: string; quotaKnown: boolean } | null
  skipped: { id: string; reason: CodexSwitchSkipReason }[]
} {
  const skipped: { id: string; reason: CodexSwitchSkipReason }[] = []
  const ordered = normalizeProviderAccountOrder(accounts, order)
  for (const account of accountsAfterInOrder(ordered, activeId)) {
    const { id, lastAuthenticatedAt, signedOutAt } = account
    const latest = getObservedAccountUsage(observations, {
      accountId: id,
      runtime: 'host',
      wslDistro: null
    })
    const { reading, spent, signedOut, staleToken } = readAccountSwitchUsage(
      latest,
      lastAuthenticatedAt,
      undefined,
      now
    )
    let reason: CodexSwitchSkipReason | undefined
    if (!isHostCodexSwitchAccount(account)) {
      reason = 'wsl'
    } else if (isPaused(id)) {
      reason = 'paused'
    } else if (signedOutAt !== undefined && lastAuthenticatedAt <= signedOutAt) {
      reason = 'signed-out'
    } else if ((cooldowns?.[id] ?? 0) > now) {
      reason = 'cooldown'
    } else if (spent) {
      reason = 'spent'
    } else if (signedOut) {
      reason = 'signed-out'
    } else if (staleToken) {
      reason = 'stale-token'
    }
    if (reason) {
      skipped.push({ id, reason })
      continue
    }
    const quotaKnown =
      reading?.status === 'ok' &&
      [reading.session, reading.weekly, reading.monthly].some(
        (window) =>
          window && window.usedPercent < 100 && (window.resetsAt === null || window.resetsAt > now)
      )
    return { next: { id, quotaKnown }, skipped }
  }
  return { next: null, skipped }
}
