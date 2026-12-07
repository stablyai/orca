import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { runProcess } from '@orca/process-host'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

type ProcessSpec = Parameters<typeof runProcess>[0]
type ProcessResult = Awaited<ReturnType<typeof runProcess>>
import { fetchMuseRateLimits } from './muse-usage-fetcher'
import { selectLowestCostMuseSubscriptionModel } from './muse-probe-model-selection'
import { MUSE_PROBE_PROMPT, readMuseUsageViaServe, type MuseProbeChild } from './muse-serve-probe'
import { deriveMuseAccountKey, writeMuseProbeAccountRecord } from './muse-probe-policy'

const NOW = 1_800_000_000_000
const HELP_WITH_USAGE =
  'Usage: muse [options]\n\nCommands:\n  usage  Show allowance\n  serve  Start MSP\n'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function okCmd(stdout: string, code = 0, stderr = ''): ProcessResult {
  return {
    stdout,
    stderr,
    code,
    signal: null,
    timedOut: false
  }
}

function makeRunCommand(
  respond: (spec: ProcessSpec) => ProcessResult
): (spec: ProcessSpec) => Promise<ProcessResult> {
  return async (spec) => respond(spec)
}

function usageJson(options: {
  used5h?: number
  usedWeekly?: number
  asOfMs?: number
  resetsAtMs?: number
  reason?: string | null
  allowance?: 'ok' | null
}): string {
  if (options.allowance === null) {
    return JSON.stringify({
      schemaVersion: 1,
      allowance: null,
      reason: options.reason ?? 'server_sent_no_usage',
      hint: null
    })
  }
  return JSON.stringify({
    schemaVersion: 1,
    allowance: {
      tier: 'Muse Code Everyday Usage',
      window: {
        usedPercent: options.used5h ?? 18,
        resetsAtMs: options.resetsAtMs ?? NOW + 3 * 60 * 60_000
      },
      weekly: {
        usedPercent: options.usedWeekly ?? 7,
        resetsAtMs: NOW + 5 * 24 * 60 * 60_000
      },
      asOfMs: options.asOfMs ?? NOW - 5 * 60_000,
      source: 'mint'
    },
    reason: null,
    hint: null
  })
}

const PREVIOUS_VALID: ProviderRateLimits = {
  provider: 'muse',
  session: {
    usedPercent: 42,
    windowMinutes: 300,
    resetsAt: NOW + 2 * 60 * 60_000,
    resetDescription: null
  },
  weekly: {
    usedPercent: 19,
    windowMinutes: 10_080,
    resetsAt: NOW + 4 * 24 * 60 * 60_000,
    resetDescription: null
  },
  updatedAt: NOW - 90 * 60_000,
  planType: 'Muse Code Everyday Usage',
  error: null,
  status: 'ok',
  usageMetadata: {
    source: 'cli',
    attemptedSources: ['cli'],
    probeMode: 'passive',
    observedAtMs: NOW - 95 * 60_000
  }
}

function createFakeServeChild(options: {
  models?: unknown[]
  pushUsage?: boolean
  readUsage?: boolean
  terminal?: string
}): { child: MuseProbeChild; sent: Record<string, unknown>[]; killed: boolean } {
  const events = new EventEmitter()
  const stdout = new EventEmitter()
  const sent: Record<string, unknown>[] = []
  const state = { killed: false }

  const emit = (payload: Record<string, unknown>): void => {
    queueMicrotask(() => {
      stdout.emit(
        'data',
        Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', ...payload })}\n`, 'utf8')
      )
    })
  }

  const usagePayload = {
    observedAtMs: NOW + 500,
    tier: 'Muse Code Pro',
    window: { usedPercent: 104, windowDurationMins: 300, resetsAtMs: NOW + 4 * 60 * 60_000 },
    weekly: { usedPercent: 25, resetsAtMs: NOW + 6 * 24 * 60 * 60_000 }
  }

  const child: MuseProbeChild = {
    stdin: {
      write(data: string) {
        const parsed: unknown = JSON.parse(data.trim())
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          return
        }
        const msg: Record<string, unknown> = Object.fromEntries(Object.entries(parsed))
        sent.push(msg)
        if (msg.method === 'initialize') {
          emit({ id: msg.id, result: { serverInfo: { name: 'muse' } } })
        } else if (msg.method === 'models/list') {
          emit({ id: msg.id, result: { models: options.models ?? [] } })
        } else if (msg.method === 'session/start') {
          emit({ id: msg.id, result: { session: { sessionId: 'sess-ephemeral-1' } } })
        } else if (msg.method === 'turn/start') {
          emit({ id: msg.id, result: { turnId: 'turn-1' } })
          if (options.pushUsage) {
            emit({ method: 'usage/changed', params: usagePayload })
          }
          emit({ method: 'turn/completed', params: { terminal: options.terminal ?? 'completed' } })
        } else if (msg.method === 'usage/read') {
          emit({ id: msg.id, result: { usage: options.readUsage ? usagePayload : null } })
        }
      },
      end() {}
    },
    stdout: {
      on(event, listener) {
        stdout.on(event, listener)
      }
    },
    on(event, listener) {
      events.on(event, listener)
    },
    kill() {
      state.killed = true
    }
  }

  return {
    child,
    sent,
    get killed() {
      return state.killed
    }
  }
}

describe('Muse low-cost quota refresh probe', () => {
  it('stays disabled by default and preserves the last valid reading as stale', async () => {
    const stateDir = makeTempDir('muse-probe-disabled-')
    const runServeProbe = vi.fn()
    const runCommand = vi.fn(
      makeRunCommand((spec) =>
        spec.args?.[0] === '--help' ? okCmd(HELP_WITH_USAGE) : okCmd(usageJson({ allowance: null }))
      )
    )

    const result = await fetchMuseRateLimits({
      runCommand,
      resolveCommand: async () => '/usr/local/bin/muse',
      resolveEnvironment: async () => ({ HOME: stateDir }),
      resolveCwd: () => stateDir,
      probeStateDir: stateDir,
      previousReading: PREVIOUS_VALID,
      runServeProbe,
      now: () => NOW
    })

    expect(runServeProbe).not.toHaveBeenCalled()
    expect(result.session?.usedPercent).toBe(42)
    expect(result.weekly?.usedPercent).toBe(19)
    expect(result.usageMetadata?.stale).toBe(true)
    expect(result.usageMetadata?.probeMode).toBe('passive')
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

  it('blocks probing on API-key billing, no-subscription, or Contributor Mode env', async () => {
    const stateDir = makeTempDir('muse-probe-safety-')
    const runServeProbe = vi.fn()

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
      runServeProbe,
      now: () => NOW
    })
    expect(apiKeyUsage.status).toBe('unavailable')
    expect(apiKeyUsage.usageMetadata?.failureKind).toBe('no-subscription')
    expect(runServeProbe).not.toHaveBeenCalled()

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
      previousReading: PREVIOUS_VALID,
      runServeProbe,
      now: () => NOW
    })
    expect(runServeProbe).not.toHaveBeenCalled()
    expect(contributorEnv.status).toBe('error')
    expect(contributorEnv.session?.usedPercent).toBe(42)
    expect(contributorEnv.usageMetadata?.stale).toBe(true)
    expect(contributorEnv.error).toContain('Contributor Mode')
  })

  it('selects the lowest-consumption subscription model and excludes API-only or contributor models', () => {
    expect(
      selectLowestCostMuseSubscriptionModel([
        { id: 'muse-api-nano', billing: 'api', costMultiplier: 0.1 },
        { id: 'muse-contrib-mini', mode: 'contributor', costMultiplier: 0.2 },
        { id: 'muse-apex', billing: 'subscription', costMultiplier: 3 },
        { id: 'muse-ember', name: 'Muse Ember', billing: 'subscription', costMultiplier: 0.5 },
        { id: 'muse-disabled-ember', available: false, costMultiplier: 0.1 }
      ])
    ).toBe('muse-ember')

    expect(selectLowestCostMuseSubscriptionModel(['muse-pro', 'muse-ember-v1'])).toBe(
      'muse-ember-v1'
    )
  })

  it('runs ephemeral MSP serve handshake with lowest-cost model, reasoningEffort none, and clamps quota', async () => {
    const fake = createFakeServeChild({
      models: [
        { id: 'muse-pro', billing: 'subscription', costMultiplier: 2 },
        { id: 'muse-ember', billing: 'subscription', costMultiplier: 0.25 }
      ],
      pushUsage: true
    })

    const reading = await readMuseUsageViaServe({
      child: fake.child,
      workspaceRoot: '/tmp/hidden-probe',
      postTurnWaitMs: 0,
      now: () => NOW
    })

    expect(reading.status).toBe('ok')
    expect(reading.session?.usedPercent).toBe(100)
    expect(reading.weekly?.usedPercent).toBe(25)
    expect(reading.planType).toBe('Muse Code Pro')
    expect(reading.usageMetadata?.probeMode).toBe('active-probe')
    expect(reading.usageMetadata?.observedAtMs).toBe(NOW + 500)
    expect(fake.killed).toBe(true)

    const sessionStart = fake.sent.find((m) => m.method === 'session/start')
    expect(sessionStart?.params).toMatchObject({
      workspaceRoot: '/tmp/hidden-probe',
      model: 'muse-ember'
    })
    const turnStart = fake.sent.find((m) => m.method === 'turn/start')
    expect(turnStart?.params).toMatchObject({
      model: 'muse-ember',
      reasoningEffort: 'none',
      input: [{ type: 'text', text: MUSE_PROBE_PROMPT }]
    })
  })

  it('deduplicates concurrent probes for the same account and respects cross-session in-flight locks', async () => {
    const stateDir = makeTempDir('muse-probe-dedupe-')
    let releaseProbe!: () => void
    const probeGate = new Promise<void>((resolve) => {
      releaseProbe = resolve
    })
    const runServeProbe = vi.fn(async () => {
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
    const second = fetchMuseRateLimits(common)
    // Allow both callers to reach probe coordination before releasing the single in-flight probe.
    await new Promise((r) => setTimeout(r, 20))
    releaseProbe()
    const [r1, r2] = await Promise.all([first, second])

    expect(runServeProbe).toHaveBeenCalledTimes(1)
    expect(r1.status).toBe('ok')
    expect(r2.status).toBe('ok')
    expect(r1.session?.usedPercent).toBe(12)
    expect(r2.usageMetadata?.probeMode).toBe('active-probe')

    // Simulate another session/host holding the account lock in the shared state directory.
    const otherStateDir = makeTempDir('muse-probe-other-session-')
    const key = deriveMuseAccountKey({
      env: { HOME: otherStateDir },
      installProgram: '/usr/local/bin/muse'
    })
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
      previousReading: PREVIOUS_VALID,
      runServeProbe: otherProbe
    })
    expect(otherProbe).not.toHaveBeenCalled()
    expect(skipped.session?.usedPercent).toBe(42)
    expect(skipped.usageMetadata?.stale).toBe(true)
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
      previousReading: PREVIOUS_VALID,
      runServeProbe,
      now: () => clock
    })

    // First failure runs once and preserves last valid quota as stale.
    const first = await fetchMuseRateLimits(makeOpts())
    expect(runServeProbe).toHaveBeenCalledTimes(1)
    expect(first.status).toBe('error')
    expect(first.session?.usedPercent).toBe(42)
    expect(first.usageMetadata?.stale).toBe(true)

    // Within cooldown (5m < 10m): blocked.
    clock += 5 * 60_000
    await fetchMuseRateLimits(makeOpts())
    expect(runServeProbe).toHaveBeenCalledTimes(1)

    // Past cooldown (15m > 10m), still blocked because consecutiveFailures (1) >= maxRetries (1).
    clock += 10 * 60_000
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
})
