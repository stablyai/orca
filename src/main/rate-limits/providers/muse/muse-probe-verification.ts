import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { deriveMuseAccountKey } from './muse-probe-policy'

export async function verifyMuseProbeResult(options: {
  accountHint: string | null
  accountKey: string
  env: NodeJS.ProcessEnv
  probeResult: ProviderRateLimits
  verifyReadOnly: () => Promise<{ reading: ProviderRateLimits; accountHint: string | null }>
  now: () => number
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
  if (
    verified?.reading.status === 'ok' &&
    (options.probeResult.status !== 'ok' ||
      (verified.reading.usageMetadata?.observedAtMs ?? 0) >
        (options.probeResult.usageMetadata?.observedAtMs ?? 0))
  ) {
    return {
      reading: {
        ...verified.reading,
        usageMetadata: { ...verified.reading.usageMetadata, probeMode: 'active-probe' }
      },
      identityUncertain: false,
      accountKey: deriveMuseAccountKey({
        env: options.env,
        accountHint: verified.accountHint
      }),
      identityVerified: verified.accountHint !== null
    }
  }
  return {
    reading: options.probeResult,
    identityUncertain: false,
    accountKey: options.accountKey,
    identityVerified: options.accountHint !== null
  }
}
