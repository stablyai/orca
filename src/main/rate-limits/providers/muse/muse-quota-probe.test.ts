import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { runProcess } from '@orca/process-host'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { fetchMuseRateLimits } from './muse-usage-fetcher'
import { acquireMuseProbeClaimLock } from './muse-probe-claim-lock'
import { selectLowestCostMuseSubscriptionModel } from './muse-probe-model-selection'
import { MUSE_PROBE_PROMPT, readMuseUsageViaServe, type MuseProbeChild } from './muse-serve-probe'
import {
  deriveMuseAccountKey,
  readMuseProbeAccountRecord,
  writeMuseProbeAccountRecord
} from './muse-probe-policy'

type ProcessSpec = Parameters<typeof runProcess>[0]
type ProcessResult = Awaited<ReturnType<typeof runProcess>>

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
  asOfMs?: number | null
  allowance?: 'present' | null
  reason?: string | null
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
      asOfMs: options.asOfMs ?? NOW - 60_000,
      tier: 'Muse Code Everyday Usage',
      window: {
        usedPercent: options.used5h ?? 15,
        resetsAtMs: NOW + 3 * 60 * 60_000
      },
      weekly: {
        usedPercent: options.usedWeekly ?? 8,
        resetsAtMs: NOW + 5 * 24 * 60 * 60_000
      },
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
    resetsAt: NOW + 60_000,
    resetDescription: null
  },
  weekly: {
    usedPercent: 19,
    windowMinutes: 10_080,
    resetsAt: NOW + 3_600_000,
    resetDescription: null
  },
  updatedAt: NOW - 2 * 60 * 60_000,
  planType: 'Muse Code Everyday Usage',
  error: null,
  status: 'ok',
  usageMetadata: {
    source: 'cli',
    attemptedSources: ['cli'],
    probeMode: 'passive',
    observedAtMs: NOW - 2 * 60 * 60_000
  }
}

function createFakeServeChild(options: {
  models?: unknown[]
  providerId?: string
  profileId?: string | null
  source?: string
  modelListError?: string
  pushUsage?: boolean
  readUsage?: boolean
  terminal?: string
  onTurnCompleted?: () => void
}): {
  child: MuseProbeChild
  sent: Record<string, unknown>[]
  stdinEvents: EventEmitter
  killed: boolean
} {
  const stdout = new EventEmitter()
  const events = new EventEmitter()
  const stdinEvents = new EventEmitter()
  const sent: Record<string, unknown>[] = []
  const state = { killed: false, stdinEnded: false }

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
        if (state.stdinEnded) {
          throw new Error('ERR_STREAM_WRITE_AFTER_END')
        }
        const parsed: unknown = JSON.parse(data.trim())
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          return
        }
        const msg: Record<string, unknown> = Object.fromEntries(Object.entries(parsed))
        sent.push(msg)
        if (msg.method === 'initialize') {
          emit({ id: msg.id, result: { serverInfo: { name: 'muse' } } })
        } else if (msg.method === 'model/list') {
          if (options.modelListError) {
            emit({ id: msg.id, error: { code: -32601, message: options.modelListError } })
          } else {
            emit({
              id: msg.id,
              result: {
                models: options.models ?? [],
                providerId: options.providerId ?? 'muse',
                profileId: options.profileId ?? null,
                source: options.source ?? 'providerCatalog'
              }
            })
          }
        } else if (msg.method === 'session/start') {
          emit({ id: msg.id, result: { session: { sessionId: 'sess-ephemeral-1' } } })
        } else if (msg.method === 'turn/start') {
          emit({ id: msg.id, result: { turnId: 'turn-1' } })
          if (options.pushUsage) {
            emit({ method: 'usage/changed', params: usagePayload })
          }
          emit({ method: 'turn/completed', params: { terminal: options.terminal ?? 'completed' } })
          queueMicrotask(() => options.onTurnCompleted?.())
        } else if (msg.method === 'usage/read') {
          emit({ id: msg.id, result: { usage: options.readUsage ? usagePayload : null } })
        }
      },
      end() {
        state.stdinEnded = true
      },
      on(event, listener) {
        stdinEvents.on(event, listener)
      }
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
    stdinEvents,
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

  it('decodes MSP 1.4 modelId/displayLabel/cost objects and refuses unconfirmed or disallowed models', () => {
    expect(
      selectLowestCostMuseSubscriptionModel({
        providerId: 'muse',
        profileId: null,
        source: 'providerCatalog',
        models: [
          {
            modelId: 'openai-api-nano',
            displayLabel: 'API Nano',
            providerId: 'openai-api',
            cost: { input: 0.05, output: 0.1 }
          },
          {
            modelId: 'muse-contrib-mini',
            displayLabel: 'Contributor Mini',
            providerId: 'muse',
            profileId: 'contributor',
            cost: { input: 0.1, output: 0.2 }
          },
          {
            modelId: 'muse-apex',
            displayLabel: 'Muse Apex',
            providerId: 'muse',
            cost: { input: 3, output: 15 }
          },
          {
            modelId: 'muse-ember',
            displayLabel: 'Muse Ember',
            providerId: 'muse',
            cost: { input: 0.25, output: 1 }
          }
        ]
      })
    ).toBe('muse-ember')

    // Rejects unresolved catalogs, bare strings, and rows lacking subscription confirmation.
    expect(
      selectLowestCostMuseSubscriptionModel({
        providerId: 'custom-provider',
        profileId: null,
        source: 'providerCatalog',
        models: [
          { modelId: 'unknown-model', displayLabel: 'Unknown', cost: { input: 0.1, output: 0.1 } }
        ]
      })
    ).toBeNull()
    expect(selectLowestCostMuseSubscriptionModel(['muse-ember'])).toBeNull()
    expect(
      selectLowestCostMuseSubscriptionModel({
        providerId: 'muse',
        profileId: null,
        source: 'unresolvedCatalog',
        models: [{ modelId: 'muse-ember', displayLabel: 'Muse Ember', providerId: 'muse' }]
      })
    ).toBeNull()
  })

  it('uses MSP 1.4 model/list and session/start.modelId, omits turn/start.model, and fails closed when no model is eligible', async () => {
    const fake = createFakeServeChild({
      models: [
        {
          modelId: 'muse-pro',
          displayLabel: 'Muse Pro',
          providerId: 'muse',
          cost: { input: 2, output: 8 }
        },
        {
          modelId: 'muse-ember',
          displayLabel: 'Muse Ember',
          providerId: 'muse',
          cost: { input: 0.2, output: 0.8 }
        }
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

    expect(fake.sent.some((m) => m.method === 'model/list')).toBe(true)
    const sessionStart = fake.sent.find((m) => m.method === 'session/start')
    expect(sessionStart?.params).toMatchObject({
      workspaceRoot: '/tmp/hidden-probe',
      modelId: 'muse-ember'
    })
    expect(sessionStart?.params).not.toHaveProperty('model')
    const turnStart = fake.sent.find((m) => m.method === 'turn/start')
    expect(turnStart?.params).toMatchObject({
      reasoningEffort: 'none',
      input: [{ type: 'text', text: MUSE_PROBE_PROMPT }]
    })
    expect(turnStart?.params).not.toHaveProperty('model')

    // Fail closed if catalog has only disallowed models (must never call session/start).
    const disallowed = createFakeServeChild({
      models: [{ modelId: 'api-only', displayLabel: 'API Only', providerId: 'openai-api' }],
      providerId: 'openai-api',
      pushUsage: true
    })
    const denied = await readMuseUsageViaServe({
      child: disallowed.child,
      workspaceRoot: '/tmp/hidden-probe',
      postTurnWaitMs: 0,
      now: () => NOW
    })
    expect(denied.status).toBe('unavailable')
    expect(disallowed.sent.some((m) => m.method === 'session/start')).toBe(false)

    // Fail closed if model/list returns an RPC error (must never call session/start).
    const listFailed = createFakeServeChild({ modelListError: 'method not found', pushUsage: true })
    const errored = await readMuseUsageViaServe({
      child: listFailed.child,
      workspaceRoot: '/tmp/hidden-probe',
      postTurnWaitMs: 0,
      now: () => NOW
    })
    expect(errored.status).toBe('error')
    expect(listFailed.sent.some((m) => m.method === 'session/start')).toBe(false)
  })

  it('cancels post-turn wait on abort without writing after stdin end and handles stdin errors', async () => {
    vi.useFakeTimers()
    try {
      const controller = new AbortController()
      const fake = createFakeServeChild({
        models: [{ modelId: 'muse-ember', displayLabel: 'Muse Ember', providerId: 'muse' }],
        pushUsage: false,
        readUsage: true,
        onTurnCompleted: () => {
          queueMicrotask(() => controller.abort())
        }
      })

      const cancelled = await readMuseUsageViaServe({
        child: fake.child,
        workspaceRoot: '/tmp/hidden-probe',
        signal: controller.signal,
        postTurnWaitMs: 50,
        now: () => NOW
      })
      // Advance beyond postTurnWaitMs to ensure no late usage/read write is attempted after stdin.end().
      await vi.advanceTimersByTimeAsync(100)

      expect(cancelled.status).toBe('error')
      expect(cancelled.error).toContain('cancelled')
      expect(fake.sent.some((m) => m.method === 'usage/read')).toBe(false)

      // Stdin error event fails only the probe instead of throwing unhandled.
      const brokenPipe = createFakeServeChild({
        models: [{ modelId: 'muse-ember', displayLabel: 'Muse Ember', providerId: 'muse' }],
        pushUsage: false
      })
      const pipePromise = readMuseUsageViaServe({
        child: brokenPipe.child,
        workspaceRoot: '/tmp/hidden-probe',
        postTurnWaitMs: 1_000,
        now: () => NOW
      })
      brokenPipe.stdinEvents.emit('error', new Error('EPIPE'))
      const pipeResult = await pipePromise
      expect(pipeResult.status).toBe('error')
      expect(pipeResult.error).toContain('EPIPE')
    } finally {
      vi.useRealTimers()
    }
  })

  it('deduplicates concurrent probes in-process and enforces atomic cross-process claim locks', async () => {
    const stateDir = makeTempDir('muse-probe-dedupe-')
    let releaseProbe!: () => void
    let markProbeStarted!: () => void
    const probeStarted = new Promise<void>((resolve) => {
      markProbeStarted = resolve
    })
    const probeGate = new Promise<void>((resolve) => {
      releaseProbe = resolve
    })
    const runServeProbe = vi.fn(async () => {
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
    const second = fetchMuseRateLimits(common)
    await probeStarted
    releaseProbe()
    const [r1, r2] = await Promise.all([first, second])

    expect(runServeProbe).toHaveBeenCalledTimes(1)
    expect(r1.status).toBe('ok')
    expect(r2.status).toBe('ok')
    expect(r1.session?.usedPercent).toBe(12)
    expect(r2.usageMetadata?.probeMode).toBe('active-probe')

    // Atomic cross-process claim lock: two independent processes racing only grant one claim.
    const lockDir = makeTempDir('muse-probe-atomic-lock-')
    const [claimA, claimB] = await Promise.all([
      acquireMuseProbeClaimLock(lockDir, 'acct-race', NOW, 30_000),
      acquireMuseProbeClaimLock(lockDir, 'acct-race', NOW, 30_000)
    ])
    const winners = [claimA, claimB].filter((c) => c.acquired)
    expect(winners).toHaveLength(1)
    if (winners[0]?.acquired) {
      await winners[0].release()
    }
    // Expired lock from a crashed process is reclaimed cleanly.
    const staleClaim = await acquireMuseProbeClaimLock(lockDir, 'acct-stale', NOW - 60_000, 10_000)
    expect(staleClaim.acquired).toBe(true)
    const reclaimed = await acquireMuseProbeClaimLock(lockDir, 'acct-stale', NOW, 30_000)
    expect(reclaimed.acquired).toBe(true)
    if (reclaimed.acquired) {
      await reclaimed.release()
    }

    // Cross-session in-flight ledger lock prevents a second probe and preserves stale quota.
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

  it('handles verifyReadOnly rejection and rejects still-stale observations without clearing failures', async () => {
    const stateDir = makeTempDir('muse-probe-verify-stale-')
    const key = deriveMuseAccountKey({
      env: { HOME: stateDir },
      installProgram: '/usr/local/bin/muse'
    })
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

    // Case 1: verifyReadOnly rejects (e.g. spawn error) -> still writes failure, clears lock, preserves stale.
    let usageCallCount = 0
    const rejectedVerify = await fetchMuseRateLimits({
      runCommand: async (spec) => {
        if (spec.args?.[0] === '--help') {
          return okCmd(HELP_WITH_USAGE)
        }
        usageCallCount += 1
        if (usageCallCount === 1) {
          return okCmd(usageJson({ allowance: null }))
        }
        throw new Error('ENOENT muse spawn failed')
      },
      resolveCommand: async () => '/usr/local/bin/muse',
      resolveEnvironment: async () => ({ HOME: stateDir }),
      resolveCwd: () => stateDir,
      probeStateDir: stateDir,
      probeSettings: { enabled: true, cooldownMinutes: 10, maxRetries: 2 },
      previousReading: PREVIOUS_VALID,
      runServeProbe: failedProbe,
      now: () => NOW
    })
    expect(rejectedVerify.session?.usedPercent).toBe(42)
    expect(rejectedVerify.usageMetadata?.stale).toBe(true)
    const afterReject = await readMuseProbeAccountRecord(stateDir, key)
    expect(afterReject.inFlightUntilMs).toBeNull()
    expect(afterReject.consecutiveFailures).toBe(1)

    // Case 2: verifyReadOnly returns the same 3-hour-old stale reading -> NOT treated as probe success.
    const staleDir = makeTempDir('muse-probe-still-stale-')
    const staleKey = deriveMuseAccountKey({
      env: { HOME: staleDir },
      installProgram: '/usr/local/bin/muse'
    })
    const stillStale = await fetchMuseRateLimits({
      runCommand: makeRunCommand((spec) =>
        spec.args?.[0] === '--help'
          ? okCmd(HELP_WITH_USAGE)
          : okCmd(usageJson({ used5h: 42, usedWeekly: 19, asOfMs: NOW - 3 * 60 * 60_000 }))
      ),
      resolveCommand: async () => '/usr/local/bin/muse',
      resolveEnvironment: async () => ({ HOME: staleDir }),
      resolveCwd: () => staleDir,
      probeStateDir: staleDir,
      probeSettings: { enabled: true, inactivityThresholdMinutes: 60, maxRetries: 2 },
      previousReading: PREVIOUS_VALID,
      runServeProbe: failedProbe,
      now: () => NOW
    })
    expect(stillStale.session?.usedPercent).toBe(42)
    expect(stillStale.usageMetadata?.stale).toBe(true)
    const afterStale = await readMuseProbeAccountRecord(staleDir, staleKey)
    expect(afterStale.consecutiveFailures).toBe(1)
    expect(afterStale.lastProbeSucceededAtMs).toBeNull()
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
    expect(first.session?.usedPercent).toBe(42)
    expect(first.usageMetadata?.stale).toBe(true)

    // Within cooldown: skipped without running probe again.
    clock += 5 * 60_000
    await fetchMuseRateLimits(makeOpts())
    expect(runServeProbe).toHaveBeenCalledTimes(1)

    // After cooldown expires, maxRetries=1 still pauses automatic retries.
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
