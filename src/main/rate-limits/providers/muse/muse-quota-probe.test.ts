import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { acquireMuseProbeClaimLock } from './muse-probe-claim-lock'
import * as claims from './muse-probe-claims'
import { coordinateMuseQuotaProbe } from './muse-probe-coordinator'
import { MUSE_PROBE_TIMEOUT_MS } from './muse-serve-probe'
import { normalizeMuseQuotaProbeSettings } from '../../../../shared/agent-usage/rate-limits/muse-quota-probe-settings'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  deriveMuseAccountKey,
  readMuseProbeAccountRecord,
  writeMuseProbeAccountRecord
} from './muse-probe-policy'
import {
  NOW,
  HELP_WITH_USAGE,
  fetchMuseRateLimits,
  makeTempDir,
  okCmd,
  makeRunCommand,
  usageJson,
  previousValidForAccount,
  previousValidFor,
  type ProcessSpec
} from './muse-probe-test-support'

function coordinatorScenario() {
  const stateDir = makeTempDir('muse-coordinator-review-')
  const env = { HOME: stateDir }
  const accountHint = 'accountId:A'
  const accountKey = deriveMuseAccountKey({ env, accountHint })
  const environmentKey = deriveMuseAccountKey({ env })
  const previousReading = previousValidForAccount(accountKey)
  const readOnly: ProviderRateLimits = {
    provider: 'muse',
    session: null,
    weekly: null,
    updatedAt: NOW,
    error: 'missing',
    status: 'unavailable',
    usageMetadata: { failureKind: 'usage-unavailable' }
  }
  const probe: ProviderRateLimits = {
    ...previousReading,
    updatedAt: NOW,
    usageMetadata: { ...previousReading.usageMetadata, observedAtMs: NOW }
  }
  const options: Parameters<typeof coordinateMuseQuotaProbe>[0] = {
    accountKey,
    environmentKey,
    accountHint,
    stateDir,
    install: { kind: 'unversioned', program: 'muse', launcherPath: 'muse' },
    cwd: stateDir,
    env,
    now: () => NOW,
    probeSettings: normalizeMuseQuotaProbeSettings({ enabled: true }),
    allowProbe: false,
    readOnly,
    previousReading,
    verifyReadOnly: async () => ({ reading: readOnly, accountHint }),
    runServeProbe: async ({ onTurnStarting, onUsageAccount }) => {
      onTurnStarting?.()
      onUsageAccount?.(accountHint)
      return probe
    }
  }
  return { options, probe, readOnly, stateDir, accountKey, environmentKey, accountHint }
}

describe('Muse low-cost quota refresh probe coordinator', () => {
  it('never returns prior-account windows when identity and failure accounting both fail', async () => {
    const scenario = coordinatorScenario()
    const result = await coordinateMuseQuotaProbe({
      ...scenario.options,
      verifyReadOnly: async () => {
        writeFileSync(path.join(scenario.stateDir, `account-${scenario.accountKey}.json`), '{bad')
        return { reading: scenario.readOnly, accountHint: 'accountId:B' }
      }
    })
    expect(result.status).toBe('error')
    expect(result.session).toBeNull()
    expect(result.weekly).toBeNull()
    expect(result.error).toContain('failure could not be recorded')
  })

  it('completes the account ledger even if the environment ledger cannot be written', async () => {
    const scenario = coordinatorScenario()
    const result = await coordinateMuseQuotaProbe({
      ...scenario.options,
      runServeProbe: async ({ onTurnStarting, onUsageAccount }) => {
        onTurnStarting?.()
        onUsageAccount?.(scenario.accountHint)
        writeFileSync(
          path.join(scenario.stateDir, `account-${scenario.environmentKey}.json`),
          '{bad'
        )
        return scenario.probe
      }
    })
    expect(result.error).toContain('result could not be recorded')
    const account = await readMuseProbeAccountRecord(scenario.stateDir, scenario.accountKey)
    expect(account?.inFlightUntilMs).toBeNull()
    expect(account?.lastProbeSucceededAtMs).toBe(NOW)
  })

  it('marks a successful observation stale if its window expires during ledger completion', async () => {
    const scenario = coordinatorScenario()
    const accountPath = path.join(scenario.stateDir, `account-${scenario.accountKey}.json`)
    const result = await coordinateMuseQuotaProbe({
      ...scenario.options,
      now: () => {
        if (existsSync(accountPath)) {
          const record = JSON.parse(readFileSync(accountPath, 'utf8')) as {
            lastProbeCompletedAtMs: number | null
          }
          if (record.lastProbeCompletedAtMs === NOW) {
            return NOW + 2
          }
        }
        return NOW
      },
      runServeProbe: async ({ onTurnStarting, onUsageAccount }) => {
        onTurnStarting?.()
        onUsageAccount?.(scenario.accountHint)
        return {
          ...scenario.probe,
          session: scenario.probe.session && { ...scenario.probe.session, resetsAt: NOW + 1 }
        }
      }
    })
    expect(result.usageMetadata?.stale).toBe(true)
    const account = await readMuseProbeAccountRecord(scenario.stateDir, scenario.accountKey)
    expect(account?.lastProbeSucceededAtMs).toBe(NOW)
    expect(account?.consecutiveFailures).toBe(0)
  })

  it('returns same-account passive windows without inventing a probe success timestamp', async () => {
    const scenario = coordinatorScenario()
    const passive: ProviderRateLimits = {
      ...scenario.probe,
      usageMetadata: { source: 'cli', attemptedSources: ['cli'], probeMode: 'passive' }
    }
    const result = await coordinateMuseQuotaProbe({
      ...scenario.options,
      verifyReadOnly: async () => ({ reading: passive, accountHint: scenario.accountHint }),
      runServeProbe: async ({ onTurnStarting, onUsageAccount }) => {
        onTurnStarting?.()
        onUsageAccount?.(scenario.accountHint)
        return {
          ...scenario.probe,
          usageMetadata: { observedAtMs: NOW - 2 * 60 * 60_000 }
        }
      }
    })
    expect(result.session).toEqual(passive.session)
    expect(result.usageMetadata?.probeMode).toBe('passive')
    expect(result.usageMetadata?.observedAtMs).toBeUndefined()
    expect(result.usageMetadata?.stale).toBe(false)
    const account = await readMuseProbeAccountRecord(scenario.stateDir, scenario.accountKey)
    expect(account?.lastProbeStartedAtMs).toBe(NOW)
    expect(account?.lastProbeSucceededAtMs).toBeNull()
    expect(account?.consecutiveFailures).toBe(0)
    expect(account?.lastError).toBeNull()
  })

  it('keeps the claim until a timed-out child exits', async () => {
    const stateDir = makeTempDir('muse-probe-stuck-child-')
    const env = { HOME: stateDir }
    const key = deriveMuseAccountKey({ env })
    let exitChild!: () => void
    const exited = new Promise<void>((resolve) => {
      exitChild = resolve
    })
    const readOnly = {
      provider: 'muse' as const,
      session: null,
      weekly: null,
      updatedAt: NOW,
      error: 'missing',
      status: 'unavailable' as const,
      usageMetadata: { failureKind: 'usage-unavailable' as const }
    }
    const releaseAfterExit = claims.releaseMuseProbeClaimsAfterExit
    let released: Promise<void> | undefined
    const deferredRelease = vi
      .spyOn(claims, 'releaseMuseProbeClaimsAfterExit')
      .mockImplementation((claim, pendingExit) => {
        released = releaseAfterExit(claim, pendingExit)
        return released
      })
    vi.useFakeTimers()
    try {
      await coordinateMuseQuotaProbe({
        accountKey: key,
        environmentKey: key,
        accountHint: null,
        stateDir,
        install: { kind: 'unversioned', program: 'muse', launcherPath: 'muse' },
        cwd: stateDir,
        env,
        now: () => NOW,
        probeSettings: normalizeMuseQuotaProbeSettings({ enabled: true }),
        allowProbe: false,
        readOnly,
        previousReading: null,
        verifyReadOnly: async () => ({ reading: readOnly, accountHint: null }),
        runServeProbe: async ({ onTurnStarting, onChildExitPending }) => {
          onTurnStarting?.()
          onChildExitPending?.(exited)
          return { ...readOnly, status: 'error', error: 'child did not exit' }
        }
      })
      const claimPath = path.join(stateDir, `account-${key}.lock`)
      expect(deferredRelease).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(MUSE_PROBE_TIMEOUT_MS * 2)
      expect(existsSync(claimPath)).toBe(true)
      expect(
        (await acquireMuseProbeClaimLock(stateDir, key, NOW + MUSE_PROBE_TIMEOUT_MS * 2, 60_000))
          .acquired
      ).toBe(false)
      exitChild()
      await released
      expect(existsSync(claimPath)).toBe(false)
    } finally {
      deferredRelease.mockRestore()
      vi.useRealTimers()
    }
  })

  it('keeps passive refresh passive and applies the retry budget per verified account', async () => {
    const stateDir = makeTempDir('muse-probe-account-budget-')
    let clock = NOW
    let accountId = 'A'
    const runServeProbe = vi.fn(async () => ({
      provider: 'muse' as const,
      session: null,
      weekly: null,
      updatedAt: clock,
      error: 'failed',
      status: 'error' as const
    }))
    const opts = () => ({
      runCommand: makeRunCommand((spec) =>
        spec.args?.[0] === '--help'
          ? okCmd(HELP_WITH_USAGE)
          : okCmd(usageJson({ allowance: null, accountId }))
      ),
      resolveCommand: async () => '/usr/local/bin/muse',
      resolveEnvironment: async () => ({ HOME: stateDir }),
      resolveCwd: () => stateDir,
      probeStateDir: stateDir,
      probeSettings: { enabled: true, maxRetries: 1 },
      runServeProbe,
      now: () => clock
    })
    await fetchMuseRateLimits({ ...opts(), passiveOnly: true })
    expect(runServeProbe).not.toHaveBeenCalled()
    await fetchMuseRateLimits(opts())
    clock += 31 * 60_000
    await fetchMuseRateLimits(opts())
    expect(runServeProbe).toHaveBeenCalledTimes(1)
    accountId = 'B'
    await fetchMuseRateLimits(opts())
    expect(runServeProbe).toHaveBeenCalledTimes(2)
  })

  it('stays disabled by default, preserves same-account stale readings, and scopes fallback by account', async () => {
    const stateDir = makeTempDir('muse-probe-disabled-')
    const runServeProbe = vi.fn()
    const runCommand = vi.fn(
      makeRunCommand((spec) =>
        spec.args?.[0] === '--help' ? okCmd(HELP_WITH_USAGE) : okCmd(usageJson({ allowance: null }))
      )
    )

    const sameAccount = await fetchMuseRateLimits({
      runCommand,
      resolveCommand: async () => '/usr/local/bin/muse',
      resolveEnvironment: async () => ({ HOME: stateDir }),
      resolveCwd: () => stateDir,
      probeStateDir: stateDir,
      previousReading: previousValidFor(stateDir),
      runServeProbe,
      now: () => NOW
    })

    expect(runServeProbe).not.toHaveBeenCalled()
    expect(sameAccount.session?.usedPercent).toBe(42)
    expect(sameAccount.weekly?.usedPercent).toBe(19)
    expect(sameAccount.usageMetadata?.stale).toBe(true)
    expect(sameAccount.usageMetadata?.probeMode).toBe('passive')

    // After switching Muse accounts, the previous account's quota must never leak into fallback.
    const switchedAccount = await fetchMuseRateLimits({
      runCommand,
      resolveCommand: async () => '/usr/local/bin/muse',
      resolveEnvironment: async () => ({ HOME: stateDir }),
      resolveCwd: () => stateDir,
      probeStateDir: stateDir,
      previousReading: previousValidForAccount('different-account-key'),
      runServeProbe,
      now: () => NOW
    })

    expect(switchedAccount.session).toBeNull()
    expect(switchedAccount.weekly).toBeNull()
    expect(switchedAccount.status).toBe('unavailable')
  })

  it('never runs a probe when read-only usage is fresh even if opted in or manually triggered', async () => {
    const stateDir = makeTempDir('muse-probe-fresh-')
    const runServeProbe = vi.fn()
    const runCommand = vi.fn(
      makeRunCommand((spec) =>
        spec.args?.[0] === '--help'
          ? okCmd(HELP_WITH_USAGE)
          : okCmd(usageJson({ used5h: 11, usedWeekly: 4, asOfMs: NOW - 5 * 60_000 }))
      )
    )

    const result = await fetchMuseRateLimits({
      runCommand,
      resolveCommand: async () => '/usr/local/bin/muse',
      resolveEnvironment: async () => ({ HOME: stateDir }),
      resolveCwd: () => stateDir,
      probeStateDir: stateDir,
      probeSettings: { enabled: true, inactivityThresholdMinutes: 60 },
      allowProbe: true,
      runServeProbe,
      now: () => NOW
    })

    expect(runServeProbe).not.toHaveBeenCalled()
    expect(result.status).toBe('ok')
    expect(result.session?.usedPercent).toBe(11)
    expect(result.usageMetadata?.probeMode).toBe('passive')
    expect(result.usageMetadata?.observedAtMs).toBe(NOW - 5 * 60_000)
    expect(result.usageMetadata?.stale).toBe(false)
  })

  it('blocks probing on API-key billing, no-subscription (even with busy claim), or Contributor Mode env', async () => {
    const stateDir = makeTempDir('muse-probe-safety-')
    const runServeProbe = vi.fn()
    const accountKey = deriveMuseAccountKey({
      env: { HOME: stateDir },
      accountHint: `accountId:${stateDir}`
    })!

    // Hold a live claim lock to ensure definitive non-recoverable passive readings are never masked as busy.
    const busyClaim = await acquireMuseProbeClaimLock(stateDir, accountKey, NOW, 30_000)
    expect(busyClaim.acquired).toBe(true)
    try {
      const apiKeyUsage = await fetchMuseRateLimits({
        runCommand: makeRunCommand((spec) =>
          spec.args?.[0] === '--help'
            ? okCmd(HELP_WITH_USAGE)
            : okCmd(usageJson({ allowance: null, reason: 'api_key' }))
        ),
        resolveCommand: async () => '/usr/local/bin/muse',
        resolveEnvironment: async () => ({ HOME: stateDir }),
        resolveCwd: () => stateDir,
        probeStateDir: stateDir,
        probeSettings: { enabled: true },
        allowProbe: true,
        previousReading: previousValidForAccount(accountKey),
        runServeProbe,
        now: () => NOW
      })
      expect(apiKeyUsage.status).toBe('unavailable')
      expect(apiKeyUsage.session).toBeNull()
      expect(apiKeyUsage.usageMetadata?.failureKind).toBe('no-subscription')
      expect(runServeProbe).not.toHaveBeenCalled()
    } finally {
      if (busyClaim.acquired) {
        await busyClaim.release()
      }
    }

    const contributorEnv = await fetchMuseRateLimits({
      runCommand: makeRunCommand((spec) =>
        spec.args?.[0] === '--help'
          ? okCmd(HELP_WITH_USAGE)
          : okCmd(usageJson({ allowance: null, reason: 'server_sent_no_usage' }))
      ),
      resolveCommand: async () => '/usr/local/bin/muse',
      resolveEnvironment: async () => ({ HOME: stateDir, MUSE_CONTRIBUTOR_MODE: '1' }),
      resolveCwd: () => stateDir,
      probeStateDir: stateDir,
      probeSettings: { enabled: true },
      allowProbe: true,
      previousReading: previousValidForAccount(accountKey),
      runServeProbe,
      now: () => NOW
    })
    expect(runServeProbe).not.toHaveBeenCalled()
    expect(contributorEnv.status).toBe('error')
    expect(contributorEnv.session?.usedPercent).toBe(42)
    expect(contributorEnv.usageMetadata?.stale).toBe(true)
    expect(contributorEnv.error).toContain('Contributor Mode')
  })

  it('deduplicates concurrent probes in-process and respects cross-session in-flight ledger locks', async () => {
    const stateDir = makeTempDir('muse-probe-dedupe-')
    let releaseProbe!: () => void
    let markProbeStarted!: () => void
    const probeStarted = new Promise<void>((resolve) => {
      markProbeStarted = resolve
    })
    const probeGate = new Promise<void>((resolve) => {
      releaseProbe = resolve
    })
    const runServeProbe = vi.fn(async (opts: { onUsageAccount?: (hint: string) => void }) => {
      opts.onUsageAccount?.(`accountId:${stateDir}`)
      markProbeStarted()
      await probeGate
      return {
        provider: 'muse' as const,
        session: {
          usedPercent: 12,
          windowMinutes: 300,
          resetsAt: NOW + 10_000,
          resetDescription: null
        },
        weekly: {
          usedPercent: 5,
          windowMinutes: 10_080,
          resetsAt: NOW + 50_000,
          resetDescription: null
        },
        updatedAt: NOW,
        planType: 'Muse Code Everyday Usage',
        error: null,
        status: 'ok' as const,
        usageMetadata: {
          source: 'cli' as const,
          attemptedSources: ['cli' as const],
          probeMode: 'active-probe' as const,
          observedAtMs: NOW
        }
      }
    })
    const common = {
      runCommand: makeRunCommand((spec) =>
        spec.args?.[0] === '--help' ? okCmd(HELP_WITH_USAGE) : okCmd(usageJson({ allowance: null }))
      ),
      resolveCommand: async () => '/usr/local/bin/muse',
      resolveEnvironment: async () => ({ HOME: stateDir }),
      resolveCwd: () => stateDir,
      probeStateDir: stateDir,
      probeSettings: { enabled: true, cooldownMinutes: 15, probeIntervalMinutes: 30 },
      runServeProbe,
      now: () => NOW
    }

    const first = fetchMuseRateLimits(common)
    await probeStarted
    const accountKey = deriveMuseAccountKey({
      env: {},
      accountHint: `accountId:${stateDir}`
    })!
    const second = coordinateMuseQuotaProbe({
      accountKey,
      environmentKey: deriveMuseAccountKey({
        env: { HOME: stateDir }
      }),
      accountHint: `accountId:${stateDir}`,
      stateDir,
      install: {
        kind: 'unversioned',
        program: '/usr/local/bin/muse',
        launcherPath: '/usr/local/bin/muse'
      },
      cwd: stateDir,
      env: { HOME: stateDir },
      now: () => NOW,
      probeSettings: normalizeMuseQuotaProbeSettings(common.probeSettings),
      allowProbe: false,
      readOnly: {
        provider: 'muse',
        session: null,
        weekly: null,
        updatedAt: NOW,
        error: null,
        status: 'unavailable',
        usageMetadata: { failureKind: 'usage-unavailable' }
      },
      previousReading: null,
      verifyReadOnly: async () => {
        throw new Error('in-flight call should be joined')
      }
    })
    releaseProbe()
    const [r1, r2] = await Promise.all([first, second])

    expect(runServeProbe).toHaveBeenCalledTimes(1)
    expect(r1.status).toBe('ok')
    expect(r2.status).toBe('ok')
    expect(r1.session?.usedPercent).toBe(12)
    expect(r2.usageMetadata?.probeMode).toBe('active-probe')

    // Cross-session in-flight ledger lock prevents a second probe and preserves stale quota.
    const otherStateDir = makeTempDir('muse-probe-other-session-')
    const key = deriveMuseAccountKey({
      env: { HOME: otherStateDir },
      accountHint: `accountId:${otherStateDir}`
    })!
    await writeMuseProbeAccountRecord(otherStateDir, key, {
      inFlightUntilMs: NOW + 30_000,
      lastProbeStartedAtMs: NOW - 1_000,
      lastProbeCompletedAtMs: null,
      lastProbeSucceededAtMs: null,
      consecutiveFailures: 0,
      lastFailureAtMs: null,
      lastError: null
    })
    const otherProbe = vi.fn()
    const skipped = await fetchMuseRateLimits({
      ...common,
      resolveEnvironment: async () => ({ HOME: otherStateDir }),
      resolveCwd: () => otherStateDir,
      probeStateDir: otherStateDir,
      previousReading: previousValidForAccount(key),
      runServeProbe: otherProbe
    })
    expect(otherProbe).not.toHaveBeenCalled()
    expect(skipped.session?.usedPercent).toBe(42)
    expect(skipped.usageMetadata?.stale).toBe(true)
  })

  it('verifies failed or stale MSP outcomes via read-only usage and rejects still-stale readings', async () => {
    const stateDir = makeTempDir('muse-probe-verify-stale-')
    const key = deriveMuseAccountKey({
      env: { HOME: stateDir },
      accountHint: `accountId:${stateDir}`
    })!
    const failedProbe = vi.fn(async () => ({
      provider: 'muse' as const,
      session: null,
      weekly: null,
      updatedAt: NOW,
      error: 'Muse serve timed out',
      status: 'error' as const,
      usageMetadata: {
        source: 'cli' as const,
        attemptedSources: ['cli' as const],
        probeMode: 'active-probe' as const,
        failureKind: 'server' as const
      }
    }))

    // Case 1: verifyReadOnly runs and rejects -> writes failure, clears lock, preserves stale.
    let rejectVerifyCalls = 0
    const rejectedVerify = await fetchMuseRateLimits({
      runCommand: async (spec) => {
        if (spec.args?.[0] === '--help') {
          return okCmd(HELP_WITH_USAGE)
        }
        rejectVerifyCalls += 1
        if (rejectVerifyCalls === 1) {
          return okCmd(usageJson({ allowance: null }))
        }
        throw new Error('ENOENT muse spawn failed')
      },
      resolveCommand: async () => '/usr/local/bin/muse',
      resolveEnvironment: async () => ({ HOME: stateDir }),
      resolveCwd: () => stateDir,
      probeStateDir: stateDir,
      probeSettings: { enabled: true, cooldownMinutes: 10, maxRetries: 2 },
      previousReading: previousValidForAccount(key),
      runServeProbe: failedProbe,
      now: () => NOW
    })
    expect(rejectVerifyCalls).toBe(2)
    expect(rejectedVerify.session).toBeNull()
    const afterReject = await readMuseProbeAccountRecord(stateDir, key)
    expect(afterReject?.inFlightUntilMs).toBeNull()
    expect(afterReject?.consecutiveFailures).toBe(1)

    // Case 2: verifyReadOnly runs and returns the same 3-hour-old stale reading -> NOT treated as success.
    const staleDir = makeTempDir('muse-probe-still-stale-')
    const staleKey = deriveMuseAccountKey({
      env: { HOME: staleDir },
      accountHint: `accountId:${staleDir}`
    })!
    let staleVerifyCalls = 0
    const stillStale = await fetchMuseRateLimits({
      runCommand: makeRunCommand((spec) => {
        if (spec.args?.[0] === '--help') {
          return okCmd(HELP_WITH_USAGE)
        }
        staleVerifyCalls += 1
        return okCmd(usageJson({ used5h: 42, usedWeekly: 19, asOfMs: NOW - 3 * 60 * 60_000 }))
      }),
      resolveCommand: async () => '/usr/local/bin/muse',
      resolveEnvironment: async () => ({ HOME: staleDir }),
      resolveCwd: () => staleDir,
      probeStateDir: staleDir,
      probeSettings: { enabled: true, inactivityThresholdMinutes: 60, maxRetries: 2 },
      previousReading: previousValidForAccount(staleKey),
      runServeProbe: failedProbe,
      now: () => NOW
    })
    expect(staleVerifyCalls).toBe(2)
    expect(stillStale.session?.usedPercent).toBe(42)
    expect(stillStale.usageMetadata?.stale).toBe(true)
    const afterStale = await readMuseProbeAccountRecord(staleDir, staleKey)
    expect(afterStale?.consecutiveFailures).toBe(1)
    expect(afterStale?.lastProbeSucceededAtMs).toBeNull()

    // Case 3: MSP returns `ok` with an unchanged stale observedAtMs -> runs verifyReadOnly and recovers if fresh.
    const staleMspDir = makeTempDir('muse-probe-stale-msp-')
    const staleMspKey = deriveMuseAccountKey({
      env: { HOME: staleMspDir },
      accountHint: `accountId:${staleMspDir}`
    })!
    let mspVerifyCalls = 0
    const staleMspProbe = vi.fn(async () => ({
      provider: 'muse' as const,
      session: {
        usedPercent: 42,
        windowMinutes: 300,
        resetsAt: NOW + 60_000,
        resetDescription: null
      },
      weekly: {
        usedPercent: 19,
        windowMinutes: 10_080,
        resetsAt: NOW + 3_600_000,
        resetDescription: null
      },
      updatedAt: NOW,
      planType: 'Muse Code Everyday Usage',
      error: null,
      status: 'ok' as const,
      usageMetadata: {
        source: 'cli' as const,
        attemptedSources: ['cli' as const],
        probeMode: 'active-probe' as const,
        observedAtMs: NOW - 3 * 60 * 60_000
      }
    }))
    const recoveredViaVerify = await fetchMuseRateLimits({
      runCommand: makeRunCommand((spec) => {
        if (spec.args?.[0] === '--help') {
          return okCmd(HELP_WITH_USAGE)
        }
        mspVerifyCalls += 1
        return mspVerifyCalls === 1
          ? okCmd(usageJson({ allowance: null }))
          : okCmd(usageJson({ used5h: 17, usedWeekly: 9, asOfMs: NOW - 5_000 }))
      }),
      resolveCommand: async () => '/usr/local/bin/muse',
      resolveEnvironment: async () => ({ HOME: staleMspDir }),
      resolveCwd: () => staleMspDir,
      probeStateDir: staleMspDir,
      probeSettings: { enabled: true, inactivityThresholdMinutes: 60, maxRetries: 2 },
      previousReading: previousValidForAccount(staleMspKey),
      runServeProbe: staleMspProbe,
      now: () => NOW
    })
    expect(mspVerifyCalls).toBe(2)
    expect(recoveredViaVerify.status).toBe('ok')
    expect(recoveredViaVerify.session?.usedPercent).toBe(17)
    expect(recoveredViaVerify.usageMetadata?.stale).toBe(false)
    const afterMspRecovery = await readMuseProbeAccountRecord(staleMspDir, staleMspKey)
    expect(afterMspRecovery?.consecutiveFailures).toBe(0)
    expect(afterMspRecovery?.lastProbeSucceededAtMs).toBe(NOW)
  })

  it('enforces cooldown and maxRetries bounds, preserves stale quota on failure, and resets retries on fresh passive read', async () => {
    const stateDir = makeTempDir('muse-probe-retry-')
    let clock = NOW
    const runServeProbe = vi.fn(async () => ({
      provider: 'muse' as const,
      session: null,
      weekly: null,
      updatedAt: clock,
      error: 'Muse serve timed out',
      status: 'error' as const,
      usageMetadata: {
        source: 'cli' as const,
        attemptedSources: ['cli' as const],
        probeMode: 'active-probe' as const,
        failureKind: 'server' as const
      }
    }))
    let readOnlyOutput = usageJson({ allowance: null })
    const makeOpts = () => ({
      runCommand: makeRunCommand((spec) =>
        spec.args?.[0] === '--help' ? okCmd(HELP_WITH_USAGE) : okCmd(readOnlyOutput)
      ),
      resolveCommand: async () => '/usr/local/bin/muse',
      resolveEnvironment: async () => ({ HOME: stateDir }),
      resolveCwd: () => stateDir,
      probeStateDir: stateDir,
      probeSettings: {
        enabled: true,
        cooldownMinutes: 10,
        maxRetries: 1,
        inactivityThresholdMinutes: 60
      },
      previousReading: previousValidFor(stateDir),
      runServeProbe,
      now: () => clock
    })

    // First failure runs once and preserves last valid quota as stale.
    const first = await fetchMuseRateLimits(makeOpts())
    expect(runServeProbe).toHaveBeenCalledTimes(1)
    expect(first.session?.usedPercent).toBe(42)
    expect(first.usageMetadata?.stale).toBe(true)

    // Within cooldown: skipped without running probe again.
    clock += 5 * 60_000
    await fetchMuseRateLimits({ ...makeOpts(), allowProbe: true })
    expect(runServeProbe).toHaveBeenCalledTimes(1)

    // After cooldown expires, maxRetries=1 still pauses automatic retries.
    clock += 26 * 60_000
    await fetchMuseRateLimits(makeOpts())
    expect(runServeProbe).toHaveBeenCalledTimes(1)

    // A fresh passive reading resets consecutiveFailures, allowing a future probe after inactivity.
    readOnlyOutput = usageJson({ used5h: 20, asOfMs: clock - 60_000 })
    const passiveOk = await fetchMuseRateLimits(makeOpts())
    expect(passiveOk.status).toBe('ok')
    expect(passiveOk.session?.usedPercent).toBe(20)
    expect(passiveOk.usageMetadata?.stale).toBe(false)

    // After another inactivity period + cooldown, probe is eligible again.
    clock += 70 * 60_000
    readOnlyOutput = usageJson({ allowance: null })
    await fetchMuseRateLimits(makeOpts())
    expect(runServeProbe).toHaveBeenCalledTimes(2)
  })

  it('increments the current ledger after a concurrent passive reset', async () => {
    const stateDir = makeTempDir('muse-probe-ledger-race-')
    const key = deriveMuseAccountKey({
      env: {},
      accountHint: `accountId:${stateDir}`
    })!
    await writeMuseProbeAccountRecord(stateDir, key, {
      inFlightUntilMs: null,
      lastProbeStartedAtMs: null,
      lastProbeCompletedAtMs: null,
      lastProbeSucceededAtMs: null,
      consecutiveFailures: 1,
      lastFailureAtMs: NOW - 10_000,
      lastError: 'old'
    })
    let release!: () => void
    let started!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const waiting = new Promise<void>((resolve) => {
      started = resolve
    })
    let output = usageJson({ allowance: null })
    const options = {
      runCommand: makeRunCommand((spec: ProcessSpec) =>
        spec.args?.[0] === '--help' ? okCmd(HELP_WITH_USAGE) : okCmd(output)
      ),
      resolveCommand: async () => '/usr/local/bin/muse',
      resolveEnvironment: async () => ({ HOME: stateDir }),
      resolveCwd: () => stateDir,
      probeStateDir: stateDir,
      probeSettings: { enabled: true, maxRetries: 2 },
      runServeProbe: async () => {
        started()
        await gate
        return {
          provider: 'muse' as const,
          session: null,
          weekly: null,
          updatedAt: NOW,
          error: 'failed',
          status: 'error' as const
        }
      },
      now: () => NOW
    }
    const first = fetchMuseRateLimits(options)
    await waiting
    output = usageJson({ asOfMs: NOW + 1 })
    await fetchMuseRateLimits(options)
    output = usageJson({ allowance: null })
    release()
    await first
    expect((await readMuseProbeAccountRecord(stateDir, key))?.consecutiveFailures).toBe(1)
    expect((await readMuseProbeAccountRecord(stateDir, key))?.lastFailureAtMs).toBe(NOW + 1)
  })

  it('does not spend retry budget when cancelled before a turn is sent', async () => {
    const stateDir = makeTempDir('muse-probe-cancel-')
    const key = deriveMuseAccountKey({
      env: {},
      accountHint: `accountId:${stateDir}`
    })!
    const controller = new AbortController()
    let started!: () => void
    const waiting = new Promise<void>((resolve) => {
      started = resolve
    })
    const pending = fetchMuseRateLimits({
      runCommand: makeRunCommand((spec) =>
        spec.args?.[0] === '--help' ? okCmd(HELP_WITH_USAGE) : okCmd(usageJson({ allowance: null }))
      ),
      resolveCommand: async () => '/usr/local/bin/muse',
      resolveEnvironment: async () => ({ HOME: stateDir }),
      resolveCwd: () => stateDir,
      probeStateDir: stateDir,
      probeSettings: { enabled: true, maxRetries: 1 },
      signal: controller.signal,
      runServeProbe: async ({ signal }) => {
        started()
        await new Promise<void>((resolve) =>
          signal?.addEventListener('abort', () => resolve(), { once: true })
        )
        return {
          provider: 'muse',
          session: null,
          weekly: null,
          updatedAt: NOW,
          error: 'cancelled',
          status: 'error'
        }
      },
      now: () => NOW
    })
    await waiting
    controller.abort()
    await pending
    const record = await readMuseProbeAccountRecord(stateDir, key)
    expect(record?.consecutiveFailures).toBe(0)
    expect(record?.lastProbeStartedAtMs).toBeNull()
    expect(record?.inFlightUntilMs).toBeNull()
  })
})
