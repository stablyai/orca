import { usageSignedOutAt } from '../agent-usage/rate-limits/usage-sign-out'
import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import { subscriptionSpentUntil } from './next-account-in-order'
import type { CodexManagedAccount } from './managed-account-types'
import { switchDestinationBlock } from './switch-destination'

const noPauses = new Set<string>()

export const ACCOUNT_USAGE_STALE_THRESHOLD_MS = 30 * 60 * 1000

export function isHostCodexSwitchAccount(
  account: Pick<CodexManagedAccount, 'id' | 'managedHomeRuntime' | 'managedHomePath'>
): boolean {
  return switchDestinationBlock(account, noPauses) !== 'other-runtime'
}

export function readAccountSwitchUsage(
  latest: ProviderRateLimits | null,
  lastAuthenticatedAt: number,
  modelWindow: 'fableWeekly' | undefined,
  now: number
) {
  const reading =
    latest && now - latest.updatedAt <= ACCOUNT_USAGE_STALE_THRESHOLD_MS ? latest : null
  // Confirmed sign-out survives cache expiry. A stale token may be renewed by Codex.
  const signedOutAt = latest ? usageSignedOutAt(latest) : undefined
  return {
    reading,
    spent: subscriptionSpentUntil(reading, modelWindow, now) !== undefined,
    signedOut: signedOutAt !== undefined && lastAuthenticatedAt <= signedOutAt,
    staleToken:
      reading?.usageMetadata?.failureKind === 'stale-token' &&
      lastAuthenticatedAt <= reading.updatedAt
  }
}
