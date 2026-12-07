import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  isMuseQuotaReadingStale,
  type MuseQuotaProbeSettings
} from '../../../../shared/agent-usage/rate-limits/muse-quota-probe-settings'
import { readMuseVersionFile, type MuseInstall } from './muse-install-layout'
import { acquireMuseProbeClaimLock } from './muse-probe-claim-lock'
import {
  applyMuseProbeFallback,
  classifyMuseReadOnlyState,
  detectUnauthorizedMuseProbeEnv,
  evaluateMuseProbeEligibility,
  readMuseProbeAccountRecord,
  writeMuseProbeAccountRecord
} from './muse-probe-policy'
import { MUSE_PROBE_TIMEOUT_MS, runMuseServeQuotaProbe } from './muse-serve-probe'

// In-process account-level deduplication for active quota probes (registered synchronously before any await).
const inFlightProbeByAccount = new Map<string, Promise<ProviderRateLimits>>()

export function coordinateMuseQuotaProbe(options: {
  accountKey: string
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
  verifyReadOnly: () => Promise<ProviderRateLimits>
}): Promise<ProviderRateLimits> {
  const { accountKey, stateDir, install, cwd, env, signal, now, probeSettings, allowProbe } =
    options

  // Scope fallback quota strictly to the active Muse account so account switches never leak prior quota.
  const previousReading =
    options.previousReading?.usageMetadata?.accountKey === accountKey
      ? options.previousReading
      : null

  // Return definitive passive readings unchanged even if another process holds the probe claim.
  const readOnlyState = classifyMuseReadOnlyState(options.readOnly, now(), probeSettings)
  if (readOnlyState === 'fresh' || readOnlyState === 'non-recoverable') {
    return Promise.resolve(options.readOnly)
  }

  const authorized = probeSettings.enabled || allowProbe
  if (!authorized) {
    return Promise.resolve(
      applyMuseProbeFallback({
        previousReading,
        readOnly: options.readOnly,
        accountKey,
        markStale: true
      })
    )
  }

  // Never join or start a probe when metered API billing or Contributor Mode is active in env.
  const envRejection = detectUnauthorizedMuseProbeEnv(env)
  if (envRejection) {
    return Promise.resolve(
      applyMuseProbeFallback({
        previousReading,
        readOnly: options.readOnly,
        probeError: envRejection,
        accountKey,
        markStale: true
      })
    )
  }

  const existing = inFlightProbeByAccount.get(accountKey)
  if (existing) {
    return existing
  }

  const execute = async (): Promise<ProviderRateLimits> => {
    // Atomically claim cross-process ownership before reading eligibility so Desktop + orcad cannot race.
    const claim = await acquireMuseProbeClaimLock(
      stateDir,
      accountKey,
      now(),
      MUSE_PROBE_TIMEOUT_MS
    )
    if (!claim.acquired) {
      return applyMuseProbeFallback({
        previousReading,
        readOnly: options.readOnly,
        probeError: 'Another Muse quota probe is already in progress for this account.',
        retryAtMs: claim.retryAtMs,
        accountKey,
        markStale: true
      })
    }

    try {
      const record = await readMuseProbeAccountRecord(stateDir, accountKey)
      const decision = evaluateMuseProbeEligibility({
        readOnly: options.readOnly,
        settings: probeSettings,
        allowProbe,
        env,
        record,
        now: now()
      })
      if (!decision.allow) {
        if (decision.reason === 'non-recoverable-failure' || decision.reason === 'reading-fresh') {
          return options.readOnly
        }
        return applyMuseProbeFallback({
          previousReading,
          readOnly: options.readOnly,
          probeError: decision.detail ?? null,
          retryAtMs: decision.retryAtMs,
          accountKey,
          markStale: true
        })
      }

      const startedAt = now()
      if (!(await claim.renew(startedAt, MUSE_PROBE_TIMEOUT_MS))) {
        return applyMuseProbeFallback({
          previousReading,
          readOnly: options.readOnly,
          probeError: 'Another Muse quota probe is already in progress for this account.',
          accountKey,
          markStale: true
        })
      }

      await writeMuseProbeAccountRecord(stateDir, accountKey, {
        ...record,
        inFlightUntilMs: startedAt + MUSE_PROBE_TIMEOUT_MS,
        lastProbeStartedAtMs: startedAt
      })

      // Re-verify claim ownership right before launching the turn in case this coordinator stalled.
      if (!(await claim.isOwned())) {
        return applyMuseProbeFallback({
          previousReading,
          readOnly: options.readOnly,
          probeError: 'Another Muse quota probe is already in progress for this account.',
          accountKey,
          markStale: true
        })
      }

      const runProbe = options.runServeProbe ?? runMuseServeQuotaProbe
      let probeResult: ProviderRateLimits = await runProbe({
        program: install.program,
        cwd,
        env,
        signal,
        now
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

      const probeReturnedFresh =
        probeResult.status === 'ok' &&
        !isMuseQuotaReadingStale(probeResult, now(), probeSettings.inactivityThresholdMinutes)

      // If MSP failed, omitted usage, or returned a stale observation, verify with zero-cost `muse usage --json`.
      if (!probeReturnedFresh && !signal?.aborted) {
        const verified = await options.verifyReadOnly().catch(() => null)
        if (
          verified?.status === 'ok' &&
          (!isMuseQuotaReadingStale(verified, now(), probeSettings.inactivityThresholdMinutes) ||
            probeResult.status !== 'ok')
        ) {
          probeResult = {
            ...verified,
            usageMetadata: {
              ...verified.usageMetadata,
              probeMode: 'active-probe',
              accountKey
            }
          }
        }
      }

      const completedAt = now()
      // Only commit probe success when the returned observation is actually fresh, not the same stale reading.
      const isFreshObservation =
        probeResult.status === 'ok' &&
        !isMuseQuotaReadingStale(probeResult, completedAt, probeSettings.inactivityThresholdMinutes)
      const stillOwnsClaim = await claim.isOwned()
      if (isFreshObservation) {
        if (stillOwnsClaim) {
          await writeMuseProbeAccountRecord(stateDir, accountKey, {
            inFlightUntilMs: null,
            lastProbeStartedAtMs: startedAt,
            lastProbeCompletedAtMs: completedAt,
            lastProbeSucceededAtMs: completedAt,
            consecutiveFailures: 0,
            lastFailureAtMs: record.lastFailureAtMs,
            lastError: null
          })
        }
        return {
          ...probeResult,
          usageMetadata: {
            ...probeResult.usageMetadata,
            probeMode: 'active-probe',
            accountKey,
            stale: false
          }
        }
      }

      const failureError =
        probeResult.status === 'ok'
          ? 'Muse quota probe did not refresh the stale observation.'
          : (probeResult.error ?? 'Muse quota refresh probe failed.')

      if (stillOwnsClaim) {
        await writeMuseProbeAccountRecord(stateDir, accountKey, {
          inFlightUntilMs: null,
          lastProbeStartedAtMs: startedAt,
          lastProbeCompletedAtMs: completedAt,
          lastProbeSucceededAtMs: record.lastProbeSucceededAtMs,
          consecutiveFailures: record.consecutiveFailures + 1,
          lastFailureAtMs: completedAt,
          lastError: failureError
        })
      }

      return applyMuseProbeFallback({
        previousReading,
        readOnly: options.readOnly,
        probeError: failureError,
        accountKey,
        markStale: true
      })
    } finally {
      await claim.release()
    }
  }

  const pending = execute().finally(() => {
    inFlightProbeByAccount.delete(accountKey)
  })
  inFlightProbeByAccount.set(accountKey, pending)
  return pending
}
