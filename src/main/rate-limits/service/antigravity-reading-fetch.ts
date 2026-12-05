import {
  localAccountRuntimeTargetKey,
  type LocalAccountRuntimeTarget
} from '../../../shared/agent-accounts/local-account-runtime'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export function sameAntigravityAccountList(
  left: readonly AntigravityAccountUsage[],
  right: readonly AntigravityAccountUsage[]
): boolean {
  if (left.length !== right.length) {
    return false
  }
  return left.every((entry, index) => {
    const other = right[index]
    return (
      entry.accountId === other.accountId &&
      entry.email === other.email &&
      entry.active === other.active &&
      entry.selected === other.selected &&
      entry.rateLimits?.updatedAt === other.rateLimits?.updatedAt &&
      entry.rateLimits?.status === other.rateLimits?.status
    )
  })
}

export function stampAttributedAntigravityReading(
  limits: ProviderRateLimits,
  target: RateLimitRuntimeTarget,
  account: { id: string | null; email: string | null }
): ProviderRateLimits {
  const baseProvenance =
    limits.usageMetadata?.authProvenance ?? localAccountRuntimeTargetKey(target)
  const authProvenance = account.id
    ? `${baseProvenance}:account:${account.id}`
    : account.email
      ? `${baseProvenance}:email:${account.email}`
      : baseProvenance
  return {
    ...limits,
    usageMetadata: {
      ...limits.usageMetadata,
      authProvenance,
      account,
      ...(account.id
        ? {
            readingAccount: {
              accountId: account.id,
              runtime: target.runtime,
              wslDistro: target.wslDistro
            }
          }
        : {})
    }
  }
}

export function fetchAntigravityReadingForTarget(options: {
  signal: AbortSignal
  target: LocalAccountRuntimeTarget
  targetKey: string
  networkProxySettings?: NetworkProxySettings
  accountSwitchingEnabled: () => boolean
  isStillValid: () => boolean
}): Promise<ProviderRateLimits | null> {
  return import('../providers/antigravity/antigravity-usage-fetcher')
    .then(({ fetchAntigravityRateLimits }) =>
      options.isStillValid()
        ? fetchAntigravityRateLimits({
            signal: options.signal,
            target: options.target,
            networkProxySettings: options.networkProxySettings,
            accountSwitchingEnabled: options.accountSwitchingEnabled
          })
        : null
    )
    .catch((err): ProviderRateLimits => ({
      provider: 'antigravity',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: err instanceof Error ? err.message : 'Unknown error',
      status: 'error',
      usageMetadata: { authProvenance: options.targetKey }
    }))
}
