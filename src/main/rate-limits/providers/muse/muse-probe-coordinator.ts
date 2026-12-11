import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  isMuseQuotaReadingStale,
  type MuseQuotaProbeSettings
} from '../../../../shared/agent-usage/rate-limits/muse-quota-probe-settings'
import { readMuseVersionFile, type MuseInstall } from './muse-install-layout'
import { acquireMuseProbeClaims, releaseMuseProbeClaims } from './muse-probe-claims'
import {
  applyMuseProbeFallback,
  classifyMuseReadOnlyState,
  detectUnauthorizedMuseProbeEnv
} from './muse-probe-policy'
import {
  cancelMuseProbeLedgers,
  completeMuseProbeLedgers,
  startMuseProbeLedgers
} from './muse-probe-ledger'
import { verifyMuseProbeResult } from './muse-probe-verification'
import { MUSE_PROBE_TIMEOUT_MS, runMuseServeQuotaProbe } from './muse-serve-probe'

// In-process account-level deduplication for active quota probes (registered synchronously before any await).
const inFlightProbeByAccount = new Map<string, Promise<ProviderRateLimits>>()

export function coordinateMuseQuotaProbe(options: {
  accountKey: string
  environmentKey: string
  accountHint: string | null
  stateDir: string
  install: MuseInstall
  cwd: string
  env: NodeJS.ProcessEnv
  signal?: AbortSignal
  now: () => number
  probeSettings: MuseQuotaProbeSettings
  allowProbe: boolean
  readOnly: ProviderRateLimits
  previousReading: ProviderRateLimits | null
  runServeProbe?: typeof runMuseServeQuotaProbe
  verifyReadOnly: () => Promise<{ reading: ProviderRateLimits; accountHint: string | null }>
}): Promise<ProviderRateLimits> {
  const {
    accountKey,
    environmentKey,
    stateDir,
    install,
    cwd,
    env,
    signal,
    now,
    probeSettings,
    allowProbe
  } = options

  // Scope fallback quota strictly to the active Muse account so account switches never leak prior quota.
  const previousReading =
    options.accountHint !== null &&
    options.previousReading?.usageMetadata?.accountIdentityVerified === true &&
    options.previousReading.usageMetadata.accountKey === accountKey
      ? options.previousReading
      : null
  const fallback = (probeError?: string | null, retryAtMs?: number): ProviderRateLimits =>
    applyMuseProbeFallback({
      previousReading,
      readOnly: options.readOnly,
      accountKey,
      probeError,
      retryAtMs,
      markStale: true
    })

  // Return definitive passive readings unchanged even if another process holds the probe claim.
  const readOnlyState = classifyMuseReadOnlyState(options.readOnly, now(), probeSettings)
  if (readOnlyState === 'fresh' || readOnlyState === 'non-recoverable') {
    return Promise.resolve(options.readOnly)
  }

  const authorized = probeSettings.enabled || allowProbe
  if (!authorized) {
    return Promise.resolve(fallback())
  }

  // Never join or start a probe when metered API billing or Contributor Mode is active in env.
  const envRejection = detectUnauthorizedMuseProbeEnv(env)
  if (envRejection) {
    return Promise.resolve(fallback(envRejection))
  }

  const existing = inFlightProbeByAccount.get(accountKey)
  if (existing) {
    return options.accountHint
      ? existing
      : Promise.resolve(
          fallback('Another Muse quota probe is already in progress for this environment.')
        )
  }

  const execute = async (): Promise<ProviderRateLimits> => {
    // Atomically claim cross-process ownership before reading eligibility so Desktop + orcad cannot race.
    const claim = await acquireMuseProbeClaims(
      stateDir,
      environmentKey,
      accountKey,
      now(),
      MUSE_PROBE_TIMEOUT_MS
    )
    if (!claim.acquired) {
      return fallback(
        'Another Muse quota probe is already in progress for this account.',
        claim.retryAtMs
      )
    }

    try {
      if (signal?.aborted) {
        return options.readOnly
      }
      const startedAt = now()
      if (!(await claim.renew(startedAt, MUSE_PROBE_TIMEOUT_MS))) {
        return fallback('Another Muse quota probe is already in progress for this account.')
      }

      const start = await startMuseProbeLedgers({
        stateDir,
        accountKey,
        environmentKey,
        startedAt,
        signal,
        readOnly: options.readOnly,
        settings: probeSettings,
        allowProbe,
        env,
        now
      })
      if (!start.ok || start.value.kind === 'unavailable') {
        return fallback('The Muse quota probe attempt could not be recorded.')
      }
      if (start.value.kind === 'cancelled') {
        return options.readOnly
      }
      if (start.value.kind === 'denied') {
        const { decision } = start.value
        if (decision.reason === 'non-recoverable-failure' || decision.reason === 'reading-fresh') {
          return options.readOnly
        }
        return fallback(decision.detail ?? null, decision.retryAtMs)
      }
      const { records } = start.value
      const cancelBeforeTurn = () => cancelMuseProbeLedgers(stateDir, startedAt, records)
      if (signal?.aborted) {
        await cancelBeforeTurn()
        return options.readOnly
      }

      // Re-verify claim ownership right before launching the turn in case this coordinator stalled.
      if (!(await claim.isOwned())) {
        return fallback('Another Muse quota probe is already in progress for this account.')
      }

      const runProbe = options.runServeProbe ?? runMuseServeQuotaProbe
      let turnStarting = false
      let probeResult: ProviderRateLimits = await runProbe({
        program: install.program,
        cwd,
        env,
        signal,
        now,
        inactivityThresholdMinutes: probeSettings.inactivityThresholdMinutes,
        onTurnStarting: () => {
          turnStarting = true
        }
      }).catch((error): ProviderRateLimits => ({
        provider: 'muse',
        session: null,
        weekly: null,
        updatedAt: now(),
        error: error instanceof Error ? error.message : String(error),
        status: 'error',
        usageMetadata: {
          source: 'cli',
          attemptedSources: ['cli'],
          probeMode: 'active-probe',
          failureKind: 'server'
        }
      }))
      if (signal?.aborted && !turnStarting) {
        await cancelBeforeTurn()
        return options.readOnly
      }

      if (
        probeResult.status === 'ok' &&
        install.kind === 'versioned' &&
        (await readMuseVersionFile(install.versionFile)) !== install.version
      ) {
        probeResult = {
          provider: 'muse',
          session: null,
          weekly: null,
          updatedAt: now(),
          error: 'Muse quota probe is unavailable. Muse updated during the probe.',
          status: 'error',
          usageMetadata: {
            source: 'cli',
            attemptedSources: ['cli'],
            probeMode: 'active-probe',
            failureKind: 'usage-unavailable'
          }
        }
      }

      let identityUncertain = false
      let resultAccountKey = accountKey
      let resultIdentityVerified = options.accountHint !== null
      // Confirm the login even when the MSP result itself is fresh.
      if (!signal?.aborted) {
        const verified = await verifyMuseProbeResult({
          accountHint: options.accountHint,
          accountKey,
          env,
          probeResult,
          verifyReadOnly: options.verifyReadOnly,
          now
        })
        probeResult = verified.reading
        identityUncertain = verified.identityUncertain
        resultAccountKey = verified.accountKey
        resultIdentityVerified = verified.identityVerified
      }

      const completedAt = now()
      // Only commit probe success when the returned observation is actually fresh, not the same stale reading.
      const isFreshObservation =
        probeResult.status === 'ok' &&
        typeof probeResult.usageMetadata?.observedAtMs === 'number' &&
        Number.isFinite(probeResult.usageMetadata.observedAtMs) &&
        !isMuseQuotaReadingStale(probeResult, completedAt, probeSettings.inactivityThresholdMinutes)
      const stillOwnsClaim = await claim.isOwned()
      if (isFreshObservation && stillOwnsClaim) {
        await completeMuseProbeLedgers(
          stateDir,
          records.map(({ key }) => key),
          completedAt,
          null
        )
        return {
          ...probeResult,
          usageMetadata: {
            ...probeResult.usageMetadata,
            probeMode: 'active-probe',
            accountKey: resultAccountKey,
            accountIdentityVerified: resultIdentityVerified,
            stale: false
          }
        }
      }

      const failureError =
        probeResult.status === 'ok'
          ? 'Muse quota probe did not refresh the stale observation.'
          : (probeResult.error ?? 'Muse quota refresh probe failed.')

      if (stillOwnsClaim) {
        await completeMuseProbeLedgers(
          stateDir,
          records.map(({ key }) => key),
          completedAt,
          failureError
        )
      }

      if (identityUncertain) {
        return probeResult
      }
      return fallback(failureError)
    } finally {
      await releaseMuseProbeClaims(claim)
    }
  }

  const pending = execute().finally(() => {
    inFlightProbeByAccount.delete(accountKey)
  })
  inFlightProbeByAccount.set(accountKey, pending)
  return pending
}
