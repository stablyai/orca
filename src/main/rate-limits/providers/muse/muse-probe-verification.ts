import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { deriveMuseAccountKey } from './muse-probe-policy'
import { isMuseQuotaReadingStale } from '../../../../shared/agent-usage/rate-limits/muse-quota-probe-settings'

export async function verifyMuseProbeResult(options: {
  accountHint: string | null
  accountKey: string
  env: NodeJS.ProcessEnv
  probeResult: ProviderRateLimits
  verifyReadOnly: () => Promise<{ reading: ProviderRateLimits; accountHint: string | null }>
  now: () => number
  inactivityThresholdMinutes: number
  probeIdentityVerified: boolean
}): Promise<{
  reading: ProviderRateLimits
  identityUncertain: boolean
  accountKey: string
  identityVerified: boolean
}> {
  const verified = await options.verifyReadOnly().catch(() => null)
  if (
    (options.accountHint !== null && verified?.accountHint !== options.accountHint) ||
    verified?.reading.usageMetadata?.failureKind === 'no-subscription' ||
    verified?.reading.usageMetadata?.failureKind === 'missing-credentials'
  ) {
    return {
      reading: {
        provider: 'muse',
        session: null,
        weekly: null,
        updatedAt: options.now(),
        error: 'Muse account changed or could not be verified during the quota probe.',
        status: 'error',
        usageMetadata: {
          source: 'cli',
          attemptedSources: ['cli'],
          probeMode: 'active-probe',
          failureKind: 'usage-unavailable'
        }
      },
      identityUncertain: true,
      accountKey: options.accountKey,
      identityVerified: false
    }
  }
  const now = options.now()
  const usable = (reading: ProviderRateLimits | undefined): reading is ProviderRateLimits =>
    reading?.status === 'ok' &&
    !isMuseQuotaReadingStale(reading, now, options.inactivityThresholdMinutes)
  const passive = verified?.reading
  const observedAt = passive?.usageMetadata?.observedAtMs
  const passiveHasTimestamp =
    typeof observedAt === 'number' && Number.isFinite(observedAt) && observedAt > 0
  const probeUsable = options.probeIdentityVerified && usable(options.probeResult)
  const passiveNewer =
    (passive?.usageMetadata?.observedAtMs ?? 0) >
    (options.probeResult.usageMetadata?.observedAtMs ?? 0)
  if (
    usable(passive) &&
    (passiveHasTimestamp || verified?.accountHint != null) &&
    (!probeUsable || passiveNewer)
  ) {
    return {
      reading: {
        ...passive,
        usageMetadata: {
          ...passive.usageMetadata,
          probeMode: passiveHasTimestamp ? 'active-probe' : 'passive'
        }
      },
      identityUncertain: false,
      accountKey: deriveMuseAccountKey({
        env: options.env,
        accountHint: verified?.accountHint
      }),
      identityVerified: verified?.accountHint != null
    }
  }
  if (
    options.probeResult.status === 'ok' &&
    !options.probeIdentityVerified &&
    (options.accountHint !== null || verified?.accountHint != null)
  ) {
    return {
      reading: {
        ...options.probeResult,
        session: null,
        weekly: null,
        status: 'error',
        error: 'Muse could not verify the account used by the quota probe.',
        usageMetadata: {
          ...options.probeResult.usageMetadata,
          accountIdentityVerified: false,
          failureKind: 'usage-unavailable'
        }
      },
      identityUncertain: true,
      accountKey: options.accountKey,
      identityVerified: false
    }
  }
  return {
    reading: options.probeResult,
    identityUncertain: false,
    accountKey: options.accountKey,
    identityVerified: options.accountHint !== null
  }
}
