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
import type { AntigravityIsolatedProbeAccount } from '../../antigravity/native-account-usage-reading'
import type { AntigravityAccountUsageRecorder } from '../providers/antigravity/antigravity-account-usage'

/** Best-effort outgoing cache seed followed by a quiet snapshot read during an account switch. */
export async function seedAndReadAntigravitySwitchSnapshot(options: {
  recorder: AntigravityAccountUsageRecorder
  target: RateLimitRuntimeTarget
  outgoingId: string | null
  previous: ProviderRateLimits | null
  stillOwnsTarget: () => boolean
}): Promise<AntigravityAccountUsage[] | null> {
  const { recorder, target, outgoingId, previous, stillOwnsTarget } = options
  if (
    outgoingId &&
    previous?.status === 'ok' &&
    previous.usageMetadata?.account?.id === outgoingId
  ) {
    try {
      await recorder.seedCachedUsage(target, outgoingId, previous)
    } catch {
      // Caching is best-effort; still refresh for the new account.
    }
  }
  if (!stillOwnsTarget()) {
    return null
  }
  try {
    const snapshot = await recorder.readSnapshot(target)
    return stillOwnsTarget() ? snapshot.accounts : null
  } catch {
    return null
  }
}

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
      entry.displayName === other.displayName &&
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
  isolatedAccount?: AntigravityIsolatedProbeAccount | null
  isStillValid: () => boolean
}): Promise<ProviderRateLimits | null> {
  return import('../providers/antigravity/antigravity-usage-fetcher')
    .then(({ fetchAntigravityRateLimits }) =>
      options.isStillValid()
        ? fetchAntigravityRateLimits({
            signal: options.signal,
            target: options.target,
            networkProxySettings: options.networkProxySettings,
            isolatedAccount: options.isolatedAccount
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

export async function finishAntigravityAccountAttribution<TResult>(
  finish: () => Promise<TResult>
): Promise<TResult | null> {
  try {
    return await finish()
  } catch {
    return null
  }
}

export function resolveAttributedAntigravityReading(
  limits: ProviderRateLimits,
  target: RateLimitRuntimeTarget,
  finish: {
    switched?: boolean
    account?: { id: string | null; email: string | null } | null
  } | null
): { kind: 'switched' } | { kind: 'limits'; limits: ProviderRateLimits } {
  if (!finish) {
    return { kind: 'limits', limits }
  }
  if (finish.switched) {
    return { kind: 'switched' }
  }
  if (!finish.account) {
    return { kind: 'limits', limits }
  }
  return {
    kind: 'limits',
    limits: stampAttributedAntigravityReading(limits, target, finish.account)
  }
}
