import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isMuseQuotaReadingStale } from '../../../../shared/agent-usage/rate-limits/muse-quota-probe-settings'
import { completeMuseProbeLedgers, completeUnverifiedMuseProbeLedgers } from './muse-probe-ledger'
import type { MuseProbeAccountRecord } from './muse-probe-policy'

export async function completeMuseProbeReading(options: {
  stateDir: string
  records: { key: string; record: MuseProbeAccountRecord }[]
  completedAt: number
  now: () => number
  inactivityThresholdMinutes: number
  signal?: AbortSignal
  stillOwnsClaim: boolean
  identityUncertain: boolean
  accountKey: string
  identityVerified: boolean
  reading: ProviderRateLimits
}): Promise<{ kind: 'reading'; reading: ProviderRateLimits } | { kind: 'record-failed' } | null> {
  const { reading, completedAt, records, stateDir, inactivityThresholdMinutes } = options
  if (options.signal?.aborted || !options.stillOwnsClaim || options.identityUncertain) {
    return null
  }
  const observedAt = reading.usageMetadata?.observedAtMs
  const fresh =
    reading.status === 'ok' &&
    typeof observedAt === 'number' &&
    Number.isFinite(observedAt) &&
    observedAt > 0 &&
    !isMuseQuotaReadingStale(reading, completedAt, inactivityThresholdMinutes)
  const passive =
    options.identityVerified &&
    reading.status === 'ok' &&
    reading.usageMetadata?.probeMode === 'passive' &&
    !isMuseQuotaReadingStale(reading, options.now(), inactivityThresholdMinutes)
  if (fresh) {
    let failed = records.reduce<string[]>((keys, { key }) => [key, ...keys], [])
    for (let attempt = 0; attempt < 3 && failed.length; attempt += 1) {
      failed = await completeMuseProbeLedgers(stateDir, failed, completedAt, null)
    }
    if (failed.length) {
      return { kind: 'record-failed' }
    }
  } else if (passive) {
    let remaining = records
    for (let attempt = 0; attempt < 3 && remaining.length; attempt += 1) {
      const failed = await completeUnverifiedMuseProbeLedgers(stateDir, remaining, completedAt)
      remaining = remaining.filter(({ key }) => failed.includes(key))
    }
    if (remaining.length) {
      return { kind: 'record-failed' }
    }
  } else {
    return null
  }
  return {
    kind: 'reading',
    reading: {
      ...reading,
      usageMetadata: {
        ...reading.usageMetadata,
        ...(fresh ? { probeMode: 'active-probe' as const } : {}),
        accountKey: options.accountKey,
        accountIdentityVerified: options.identityVerified,
        stale: isMuseQuotaReadingStale(reading, options.now(), inactivityThresholdMinutes)
      }
    }
  }
}
