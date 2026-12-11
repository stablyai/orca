import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { fetchMuseRateLimits as fetchMuseRateLimitsActual } from './muse-usage-fetcher'
import {
  deriveMuseAccountKey,
  evaluateMuseProbeEligibility,
  applyMuseProbeFallback,
  writeMuseProbeAccountRecord
} from './muse-probe-policy'
import { parseMuseUsageStdout } from './muse-usage-response'
import { normalizeMuseQuotaProbeSettings } from '../../../../shared/agent-usage/rate-limits/muse-quota-probe-settings'
import { verifyMuseProbeResult } from './muse-probe-verification'
import {
  NOW,
  HELP_WITH_USAGE,
  makeTempDir,
  okCmd,
  makeRunCommand,
  usageJson,
  previousValidForAccount,
  type ProcessSpec
} from './muse-probe-test-support'

describe('Muse probe identity and coordination', () => {
  it('does not attribute a different probe account to a switched-back account', async () => {
    const key = deriveMuseAccountKey({ env: {}, accountHint: 'accountId:A' })
    const bReading = { ...previousValidForAccount(key), usageMetadata: { observedAtMs: NOW } }
    for (const reading of [
      {
        ...bReading,
        session: bReading.session && { ...bReading.session, usedPercent: 7 },
        usageMetadata: { observedAtMs: NOW - 1_000 }
      },
      { ...bReading, status: 'error' as const, session: null, weekly: null }
    ]) {
      const result = await verifyMuseProbeResult({
        accountHint: 'accountId:A',
        accountKey: key,
        env: {},
        probeResult: bReading,
        verifyReadOnly: async () => ({ reading, accountHint: 'accountId:A' }),
        now: () => NOW,
        inactivityThresholdMinutes: 60,
        probeIdentityVerified: false
      })
      if (reading.status === 'ok') {
        expect(result.reading.session?.usedPercent).toBe(7)
        expect(result.identityVerified).toBe(true)
      } else {
        expect(result.reading.session).toBeNull()
        expect(result.identityVerified).toBe(false)
      }
    }
  })

  it('keeps a verified fresh probe over a newer passive reading with an expired reset', async () => {
    const key = deriveMuseAccountKey({ env: {}, accountHint: 'accountId:A' })
    const probe = { ...previousValidForAccount(key), usageMetadata: { observedAtMs: NOW - 2_000 } }
    const passive = {
      ...probe,
      session: probe.session && { ...probe.session, resetsAt: NOW - 1 },
      usageMetadata: { observedAtMs: NOW - 1_000 }
    }
    const result = await verifyMuseProbeResult({
      accountHint: 'accountId:A',
      accountKey: key,
      env: {},
      probeResult: probe,
      verifyReadOnly: async () => ({ reading: passive, accountHint: 'accountId:A' }),
      now: () => NOW,
      inactivityThresholdMinutes: 60,
      probeIdentityVerified: true
    })
    expect(result.reading).toBe(probe)
  })

  it('probes without an identity but never reuses unverified quota, and rejects verified identity changes', async () => {
    const stateDir = makeTempDir('muse-probe-identity-')
    const key = deriveMuseAccountKey({
      env: {},
      accountHint: 'accountId:A'
    })
    const probe = vi.fn(async () => ({
      ...previousValidForAccount(key),
      updatedAt: NOW,
      usageMetadata: { ...previousValidForAccount(key).usageMetadata, observedAtMs: NOW }
    }))
    const options = {
      runCommand: makeRunCommand((spec: ProcessSpec) =>
        spec.args?.[0] === '--help' ? okCmd(HELP_WITH_USAGE) : okCmd(usageJson({ allowance: null }))
      ),
      resolveCommand: async () => '/usr/local/bin/muse',
      resolveEnvironment: async () => ({ HOME: stateDir }),
      resolveCwd: () => stateDir,
      probeStateDir: stateDir,
      probeSettings: { enabled: true },
      previousReading: previousValidForAccount(key),
      runServeProbe: probe,
      now: () => NOW
    }
    const unknown = await fetchMuseRateLimitsActual(options)
    expect(unknown.session?.usedPercent).toBe(42)
    expect(unknown.usageMetadata?.accountIdentityVerified).toBe(false)
    expect(unknown.usageMetadata?.accountKey).toMatch(/^env-/)
    const notReused = await fetchMuseRateLimitsActual({
      ...options,
      probeSettings: { enabled: false },
      previousReading: unknown
    })
    expect(notReused.session).toBeNull()
    expect(probe).toHaveBeenCalledTimes(1)

    let reads = 0
    const switched = await fetchMuseRateLimitsActual({
      ...options,
      probeStateDir: makeTempDir('muse-probe-switch-'),
      runCommand: makeRunCommand((spec) =>
        spec.args?.[0] === '--help'
          ? okCmd(HELP_WITH_USAGE)
          : okCmd(usageJson({ allowance: null, accountId: ++reads === 1 ? 'A' : 'B' }))
      )
    })
    expect(probe).toHaveBeenCalledTimes(2)
    expect(switched.session).toBeNull()
    expect(switched.usageMetadata?.accountKey).toBeUndefined()

    let dropReads = 0
    const dropped = await fetchMuseRateLimitsActual({
      ...options,
      probeStateDir: makeTempDir('muse-probe-drop-'),
      runCommand: makeRunCommand((spec) =>
        spec.args?.[0] === '--help'
          ? okCmd(HELP_WITH_USAGE)
          : okCmd(usageJson({ allowance: null, accountId: ++dropReads === 1 ? 'A' : undefined }))
      )
    })
    expect(dropped.session).toBeNull()
    expect(dropped.usageMetadata?.accountKey).toBeUndefined()

    const corruptDir = makeTempDir('muse-probe-corrupt-')
    writeFileSync(path.join(corruptDir, `account-${key}.json`), '{broken')
    const blocked = await fetchMuseRateLimitsActual({
      ...options,
      probeStateDir: corruptDir,
      runCommand: makeRunCommand((spec) =>
        spec.args?.[0] === '--help'
          ? okCmd(HELP_WITH_USAGE)
          : okCmd(usageJson({ allowance: null, accountId: 'A' }))
      )
    })
    expect(blocked.error).toContain('could not be recorded')
    expect(probe).toHaveBeenCalledTimes(3)
  })

  it('attributes a newer verified passive recovery to the ID it reports', async () => {
    const stateDir = makeTempDir('muse-probe-late-identity-')
    let reads = 0
    const result = await fetchMuseRateLimitsActual({
      runCommand: makeRunCommand((spec) => {
        if (spec.args?.[0] === '--help') {
          return okCmd(HELP_WITH_USAGE)
        }
        return ++reads === 1
          ? okCmd(usageJson({ allowance: null }))
          : okCmd(usageJson({ accountId: 'B', used5h: 17, asOfMs: NOW }))
      }),
      resolveCommand: async () => '/usr/local/bin/muse',
      resolveEnvironment: async () => ({ HOME: stateDir }),
      resolveCwd: () => stateDir,
      probeStateDir: stateDir,
      probeSettings: { enabled: true },
      runServeProbe: async () => ({
        ...previousValidForAccount('unverified'),
        updatedAt: NOW,
        usageMetadata: { observedAtMs: NOW - 1_000 }
      }),
      now: () => NOW
    })
    expect(result.session?.usedPercent).toBe(17)
    expect(result.usageMetadata?.accountIdentityVerified).toBe(true)
    expect(result.usageMetadata?.accountKey).toBe(
      deriveMuseAccountKey({ env: {}, accountHint: 'accountId:B' })
    )
  })

  it('shares the in-flight claim and cooldown when an identity appears', async () => {
    const stateDir = makeTempDir('muse-probe-shared-env-')
    let release!: () => void
    let started!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const waiting = new Promise<void>((resolve) => {
      started = resolve
    })
    const probe = vi.fn(async () => {
      started()
      await gate
      return {
        ...previousValidForAccount('unknown'),
        updatedAt: NOW,
        usageMetadata: { observedAtMs: NOW }
      }
    })
    const common = {
      resolveCommand: async () => '/usr/local/bin/muse',
      resolveEnvironment: async () => ({ HOME: stateDir }),
      resolveCwd: () => stateDir,
      probeStateDir: stateDir,
      probeSettings: { enabled: true },
      runServeProbe: probe,
      now: () => NOW
    }
    const runCommand = (accountId?: string) =>
      makeRunCommand((spec) =>
        spec.args?.[0] === '--help'
          ? okCmd(HELP_WITH_USAGE)
          : okCmd(usageJson({ allowance: null, accountId }))
      )
    const first = fetchMuseRateLimitsActual({ ...common, runCommand: runCommand() })
    await waiting
    const concurrent = await fetchMuseRateLimitsActual({ ...common, runCommand: runCommand('A') })
    expect(concurrent.session).toBeNull()
    expect(probe).toHaveBeenCalledTimes(1)
    release()
    await first
    const after = await fetchMuseRateLimitsActual({ ...common, runCommand: runCommand('A') })
    expect(after.session).toBeNull()
    expect(probe).toHaveBeenCalledTimes(1)
  })

  it('keeps stable payload IDs, applies the interval after failure, and preserves the newer snapshot', () => {
    const empty = parseMuseUsageStdout(usageJson({ allowance: null, accountId: 'A' }), NOW)
    const present = parseMuseUsageStdout(usageJson({ accountId: 'A' }), NOW)
    expect(empty?.accountHint).toBe('accountId:A')
    expect(present?.accountHint).toBe('accountId:A')
    expect(deriveMuseAccountKey({ env: { HOME: '/home/a' } })).not.toBe(
      deriveMuseAccountKey({ env: { HOME: '/home/b' } })
    )
    const reading = previousValidForAccount('id-test')
    const older = {
      ...reading,
      session: { ...reading.session!, usedPercent: 5 },
      usageMetadata: { ...reading.usageMetadata, observedAtMs: NOW - 3 * 60 * 60_000 }
    }
    expect(
      applyMuseProbeFallback({ previousReading: reading, readOnly: older, accountKey: 'id-test' })
        .session?.usedPercent
    ).toBe(42)
    const policy = {
      readOnly: {
        ...reading,
        status: 'unavailable' as const,
        usageMetadata: { failureKind: 'usage-unavailable' as const }
      },
      settings: normalizeMuseQuotaProbeSettings({
        enabled: true,
        cooldownMinutes: 15,
        probeIntervalMinutes: 30,
        maxRetries: 2
      }),
      allowProbe: false,
      env: {},
      now: NOW,
      record: {
        inFlightUntilMs: null,
        lastProbeStartedAtMs: NOW - 16 * 60_000,
        lastProbeCompletedAtMs: NOW - 16 * 60_000,
        lastProbeSucceededAtMs: null,
        consecutiveFailures: 1,
        lastFailureAtMs: NOW - 16 * 60_000,
        lastError: 'failed'
      }
    }
    expect(evaluateMuseProbeEligibility(policy)).toMatchObject({
      allow: false,
      reason: 'interval-active'
    })
    expect(evaluateMuseProbeEligibility({ ...policy, allowProbe: true })).toEqual({ allow: true })
  })

  it('cleans staging files when ledger publication fails', async () => {
    const dir = makeTempDir('muse-probe-ledger-write-')
    const target = path.join(dir, 'account-id-test.json')
    mkdirSync(target)
    const saved = await writeMuseProbeAccountRecord(dir, 'id-test', {
      inFlightUntilMs: null,
      lastProbeStartedAtMs: NOW,
      lastProbeCompletedAtMs: null,
      lastProbeSucceededAtMs: null,
      consecutiveFailures: 0,
      lastFailureAtMs: null,
      lastError: null
    })
    expect(saved).toBe(false)
    expect(existsSync(target)).toBe(true)
    expect(readdirSync(dir)).toEqual(['account-id-test.json'])
  })
})
