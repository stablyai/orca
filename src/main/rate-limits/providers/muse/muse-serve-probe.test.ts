import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { selectLowestCostMuseSubscriptionModel } from './muse-probe-model-selection'
import { parseMuseServeUsage } from './muse-usage-response'
import { isMuseSubscriptionLogin } from './muse-probe-environment'
import {
  buildSanitizedMuseProbeEnv,
  MUSE_PROBE_PROMPT,
  MUSE_SERVE_PROBE_ARGS,
  readMuseUsageViaServe,
  type MuseProbeChild
} from './muse-serve-probe'

const NOW = 1_800_000_000_000

function createFakeServeChild(options: {
  models?: unknown[]
  providerId?: string
  profileId?: string | null
  source?: string
  modelListError?: string
  pushUsage?: boolean
  readUsage?: boolean
  terminal?: string
  hangTurn?: boolean
  ignoreSigterm?: boolean
  ignoreSigkill?: boolean
  signalErrorOnTerm?: boolean
  requestApprovalOnTurn?: boolean
  onTurnCompleted?: () => void
  pushedUsage?: Record<string, unknown>
  usageOnRead?: Record<string, unknown>
  cachedUsage?: Record<string, unknown>
  splitUtf8?: boolean
  accountState?: string
  experimentalApi?: boolean
  changeAccountDuringSession?: boolean
}): {
  child: MuseProbeChild
  sent: Record<string, unknown>[]
  lateWrites: string[]
  killSignals: (NodeJS.Signals | undefined)[]
  stdinEvents: EventEmitter
  exit: () => void
  killed: boolean
} {
  const stdout = new EventEmitter()
  const events = new EventEmitter()
  const stdinEvents = new EventEmitter()
  const sent: Record<string, unknown>[] = []
  const lateWrites: string[] = []
  const killSignals: (NodeJS.Signals | undefined)[] = []
  const state = { killed: false, stdinEnded: false, exited: false }

  const emit = (payload: Record<string, unknown>): void => {
    queueMicrotask(() => {
      const bytes = Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', ...payload })}\n`, 'utf8')
      const split = options.splitUtf8 ? bytes.indexOf(Buffer.from('É')) : -1
      if (split >= 0) {
        stdout.emit('data', bytes.subarray(0, split + 1))
        stdout.emit('data', bytes.subarray(split + 1))
      } else {
        stdout.emit('data', bytes)
      }
    })
  }

  const exitChild = (signal: NodeJS.Signals | null): void => {
    if (state.exited) {
      return
    }
    state.exited = true
    events.emit('exit', null, signal)
    events.emit('close', null)
  }

  const usagePayload = {
    observedAtMs: NOW + 500,
    tier: 'Muse Code Pro',
    window: { usedPercent: 104, windowDurationMins: 300, resetsAtMs: NOW + 4 * 60 * 60_000 },
    weekly: { usedPercent: 25, resetsAtMs: NOW + 6 * 24 * 60 * 60_000 }
  }

  const child: MuseProbeChild = {
    pid: process.pid,
    stdin: {
      write(data: string) {
        if (state.stdinEnded) {
          lateWrites.push(data)
          throw new Error('ERR_STREAM_WRITE_AFTER_END')
        }
        const parsed: unknown = JSON.parse(data.trim())
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          return
        }
        const msg: Record<string, unknown> = Object.fromEntries(Object.entries(parsed))
        sent.push(msg)
        if (msg.method === 'initialize') {
          emit({
            id: msg.id,
            result: {
              serverInfo: { name: 'muse' },
              experimentalApi: options.experimentalApi ?? true
            }
          })
        } else if (msg.method === 'account/read') {
          emit({
            id: msg.id,
            result: { state: options.accountState ?? 'accountLogin' }
          })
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
          if (options.changeAccountDuringSession) {
            emit({ method: 'account/changed', params: { state: 'accountLogin' } })
          }
        } else if (msg.method === 'turn/start') {
          emit({ id: msg.id, result: { turnId: 'turn-1' } })
          if (options.requestApprovalOnTurn) {
            emit({ id: 'srv-approval-1', method: 'approval/request', params: { kind: 'shell' } })
            return
          }
          if (options.hangTurn) {
            return
          }
          if (options.pushUsage) {
            emit({ method: 'usage/changed', params: options.pushedUsage ?? usagePayload })
          }
          emit({ method: 'turn/completed', params: { terminal: options.terminal ?? 'completed' } })
          queueMicrotask(() => options.onTurnCompleted?.())
        } else if (msg.method === 'usage/read') {
          if (options.usageOnRead) {
            emit({ method: 'usage/changed', params: options.usageOnRead })
          }
          emit({
            id: msg.id,
            result: { usage: options.cachedUsage ?? (options.readUsage ? usagePayload : null) }
          })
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
    kill(signal) {
      state.killed = true
      killSignals.push(signal)
      if (signal === 'SIGTERM' && options.ignoreSigterm) {
        if (options.signalErrorOnTerm) {
          queueMicrotask(() => events.emit('error', new Error('kill failed')))
        }
        return
      }
      if (signal === 'SIGKILL' && options.ignoreSigkill) {
        return
      }
      exitChild(signal ?? 'SIGTERM')
    }
  }

  return {
    child,
    sent,
    lateWrites,
    killSignals,
    stdinEvents,
    exit: () => exitChild('SIGKILL'),
    get killed() {
      return state.killed
    }
  }
}

describe('Muse serve probe model selection, isolation, and transport', () => {
  it('decodes MSP 1.4 decimal-string ModelCost so cheapest model wins over name rank and refuses disallowed models', () => {
    // Non-Ember model has lower MSP 1.4 string cost than Muse Ember; fails if string costs are ignored.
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
            cost: { input: '0.05', output: '0.10', cached: '0.01', currency: 'USD' }
          },
          {
            modelId: 'muse-contrib-mini',
            displayLabel: 'Contributor Mini',
            providerId: 'muse',
            profileId: 'contributor',
            cost: { input: '0.08', output: '0.12', cached: '0.01', currency: 'USD' }
          },
          {
            modelId: 'muse-ember',
            displayLabel: 'Muse Ember',
            providerId: 'muse',
            cost: { input: '0.25', output: '1.00', cached: '0.05', currency: 'USD' }
          },
          {
            modelId: 'muse-standard',
            displayLabel: 'Muse Standard',
            providerId: 'muse',
            cost: { input: '0.10', output: '0.40', cached: '0.02', currency: 'USD' }
          }
        ]
      })
    ).toBe('muse-standard')

    // Falls back to low-cost name pattern rank when costs are omitted or tied.
    expect(
      selectLowestCostMuseSubscriptionModel({
        providerId: 'muse',
        profileId: null,
        source: 'providerCatalog',
        models: [
          { modelId: 'muse-apex', displayLabel: 'Muse Apex', providerId: 'muse' },
          { modelId: 'muse-ember', displayLabel: 'Muse Ember', providerId: 'muse' }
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
          {
            modelId: 'unknown-model',
            displayLabel: 'Unknown',
            cost: { input: '0.10', output: '0.10', cached: '0.01', currency: 'USD' }
          }
        ]
      })
    ).toBeNull()
    expect(selectLowestCostMuseSubscriptionModel(['muse-ember'])).toBeNull()
    for (const profileId of ['team_contributor', 'api_pro', 'team_metered', 'pay_as_you_go']) {
      expect(
        selectLowestCostMuseSubscriptionModel({
          providerId: 'muse',
          models: [{ modelId: 'muse-ember', profileId }]
        })
      ).toBeNull()
    }
    expect(
      selectLowestCostMuseSubscriptionModel({
        providerId: 'muse',
        profileId: null,
        source: 'unresolvedCatalog',
        models: [{ modelId: 'muse-ember', displayLabel: 'Muse Ember', providerId: 'muse' }]
      })
    ).toBeNull()
  })

  it('enforces sandbox/tool/env isolation, selects lowest string-priced model, and fails closed on approvals or errors', async () => {
    expect(MUSE_SERVE_PROBE_ARGS).toEqual([
      'serve',
      '--no-session-log',
      '--disable-shell',
      '--disable-write'
    ])

    const sanitized = buildSanitizedMuseProbeEnv({
      PATH: '/usr/local/bin:/usr/bin',
      HOME: '/Users/tester',
      MUSE_HOME: '/Users/tester/.muse',
      AWS_SECRET_ACCESS_KEY: 'super-secret',
      GITHUB_TOKEN: 'ghp_secret',
      OPENAI_API_KEY: 'sk-secret',
      DATABASE_URL: 'postgres://secret',
      MUSE_API_KEY: 'muse-api-secret',
      MUSE_CONTRIBUTOR_MODE: '1'
    })
    expect(sanitized.PATH).toBe('/usr/local/bin:/usr/bin')
    expect(sanitized.HOME).toBe('/Users/tester')
    expect(sanitized.MUSE_HOME).toBe('/Users/tester/.muse')
    expect(sanitized.MUSE_APPROVAL_MODE).toBe('denyUnmatched')
    expect(sanitized.MUSE_NO_AUTO_UPDATE).toBe('1')
    expect(sanitized.MUSE_LOGIN).toBe('0')
    expect(sanitized.MUSE_LAUNCHER_INSTALL).toBe('0')
    expect(sanitized.AWS_SECRET_ACCESS_KEY).toBeUndefined()
    expect(sanitized.GITHUB_TOKEN).toBeUndefined()
    expect(sanitized.OPENAI_API_KEY).toBeUndefined()
    expect(sanitized.DATABASE_URL).toBeUndefined()
    expect(sanitized.MUSE_API_KEY).toBeUndefined()
    expect(sanitized.MUSE_CONTRIBUTOR_MODE).toBeUndefined()

    const fake = createFakeServeChild({
      models: [
        {
          modelId: 'muse-ember',
          displayLabel: 'Muse Ember',
          providerId: 'muse',
          cost: { input: '0.50', output: '1.50', cached: '0.10', currency: 'USD' }
        },
        {
          modelId: 'muse-budget',
          displayLabel: 'Muse Budget',
          providerId: 'muse',
          cost: { input: '0.10', output: '0.30', cached: '0.02', currency: 'USD' }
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
    expect(fake.sent.find((m) => m.method === 'initialize')?.params).toMatchObject({
      capabilities: { experimentalApi: true, userInputDialogs: false }
    })
    const sessionStart = fake.sent.find((m) => m.method === 'session/start')
    expect(sessionStart?.params).toMatchObject({
      workspaceRoot: '/tmp/hidden-probe',
      modelId: 'muse-budget',
      approvalMode: 'denyUnmatched',
      config: {
        developerPrompt: '',
        mcpServers: {}
      }
    })
    expect(sessionStart?.params).not.toHaveProperty('model')
    expect((sessionStart!.params as { config: { mcpServers: unknown } }).config.mcpServers).toEqual(
      {}
    )
    const turnStart = fake.sent.find((m) => m.method === 'turn/start')
    expect(turnStart?.params).toMatchObject({
      reasoningEffort: 'none',
      input: [{ type: 'text', text: MUSE_PROBE_PROMPT }]
    })
    expect(turnStart?.params).not.toHaveProperty('model')

    // Abort immediately if the turn ever attempts tool execution via approval/request.
    const approvalAttempt = createFakeServeChild({
      models: [{ modelId: 'muse-ember', displayLabel: 'Muse Ember', providerId: 'muse' }],
      requestApprovalOnTurn: true
    })
    const approvalDenied = await readMuseUsageViaServe({
      child: approvalAttempt.child,
      workspaceRoot: '/tmp/hidden-probe',
      postTurnWaitMs: 0,
      now: () => NOW
    })
    expect(approvalDenied.status).toBe('error')
    expect(approvalDenied.error).toContain('tool approval')
    expect(approvalAttempt.killed).toBe(true)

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

  it('cancels an active post-turn wait on abort, handles stdin errors, and waits for SIGKILL on timeout', async () => {
    vi.useFakeTimers()
    try {
      const controller = new AbortController()
      const fake = createFakeServeChild({
        models: [{ modelId: 'muse-ember', displayLabel: 'Muse Ember', providerId: 'muse' }],
        pushUsage: false,
        readUsage: true
      })

      const probePromise = readMuseUsageViaServe({
        child: fake.child,
        workspaceRoot: '/tmp/hidden-probe',
        signal: controller.signal,
        postTurnWaitMs: 50,
        now: () => NOW
      })

      // Advance partially into the 50ms post-turn wait so conn.wait() is actively pending before abort.
      await vi.advanceTimersByTimeAsync(10)
      expect(fake.sent.some((m) => m.method === 'turn/start')).toBe(true)
      expect(fake.sent.some((m) => m.method === 'usage/read')).toBe(false)
      expect(vi.getTimerCount()).toBe(2)

      controller.abort()
      const cancelled = await probePromise
      expect(vi.getTimerCount()).toBe(0)

      // Advance beyond postTurnWaitMs to ensure no late usage/read write is attempted after stdin.end().
      await vi.advanceTimersByTimeAsync(100)

      expect(cancelled.status).toBe('error')
      expect(cancelled.error).toContain('cancelled')
      expect(fake.lateWrites).toEqual([])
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

      // Timed-out child ignoring SIGTERM keeps probe pending until SIGKILL terminates it.
      const stuck = createFakeServeChild({
        models: [{ modelId: 'muse-ember', displayLabel: 'Muse Ember', providerId: 'muse' }],
        hangTurn: true,
        ignoreSigterm: true,
        ignoreSigkill: true,
        signalErrorOnTerm: true
      })
      let settled = false
      const timeoutPromise = readMuseUsageViaServe({
        child: stuck.child,
        workspaceRoot: '/tmp/hidden-probe',
        timeoutMs: 100,
        sigtermGraceMs: 50,
        now: () => NOW
      }).then((result) => {
        settled = true
        return result
      })

      await vi.advanceTimersByTimeAsync(100)
      expect(stuck.killSignals).toEqual(['SIGTERM'])
      expect(settled).toBe(false)

      await vi.advanceTimersByTimeAsync(50)
      expect(stuck.killSignals).toEqual(['SIGTERM', 'SIGKILL'])
      expect(settled).toBe(false)
      stuck.exit()
      const timedOut = await timeoutPromise
      expect(settled).toBe(true)
      expect(timedOut.status).toBe('error')
      expect(timedOut.error).toContain('in time')
    } finally {
      vi.useRealTimers()
    }
  })

  it('settles after SIGKILL while exposing the pending child exit', async () => {
    vi.useFakeTimers()
    try {
      const stuck = createFakeServeChild({
        models: [{ modelId: 'muse-ember', providerId: 'muse' }],
        hangTurn: true,
        ignoreSigterm: true,
        ignoreSigkill: true
      })
      let childExited: Promise<void> | undefined
      const result = readMuseUsageViaServe({
        child: stuck.child,
        workspaceRoot: '/tmp',
        timeoutMs: 100,
        sigtermGraceMs: 50,
        sigkillGraceMs: 50,
        now: () => NOW,
        onChildExitPending: (exited) => {
          childExited = exited
        }
      })
      await vi.advanceTimersByTimeAsync(200)
      expect((await result).error).toContain('did not exit')
      expect(childExited).toBeDefined()
      let exited = false
      void childExited?.then(() => {
        exited = true
      })
      await Promise.resolve()
      expect(exited).toBe(false)
      stuck.exit()
      await childExited
      expect(exited).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('requires an observation timestamp and keeps the newest pushed or cached usage', async () => {
    expect(isMuseSubscriptionLogin({ state: 'accountLogin', label: 'display-only' })).toBe(true)
    expect(isMuseSubscriptionLogin({ state: 'apiKey', label: 'display-only' })).toBe(false)
    expect(parseMuseServeUsage({ window: { usedPercent: 10 } }, NOW)).toBeNull()
    const old = { observedAtMs: NOW - 2 * 60 * 60_000, window: { usedPercent: 41 } }
    const fresh = { observedAtMs: NOW - 1_000, window: { usedPercent: 7 } }
    const fake = createFakeServeChild({
      models: [{ modelId: 'muse-ember', providerId: 'muse' }],
      pushUsage: true,
      pushedUsage: old,
      readUsage: true
    })
    const cached = await readMuseUsageViaServe({
      child: fake.child,
      workspaceRoot: '/tmp',
      postTurnWaitMs: 0,
      now: () => NOW
    })
    expect(fake.sent.some((message) => message.method === 'usage/read')).toBe(true)
    expect(cached.usageMetadata?.observedAtMs).toBe(NOW + 500)

    const notification = createFakeServeChild({
      models: [{ modelId: 'muse-ember', providerId: 'muse' }],
      pushUsage: true,
      pushedUsage: old,
      usageOnRead: fresh,
      cachedUsage: { observedAtMs: NOW - 2_000, window: { usedPercent: 55 } }
    })
    const pushed = await readMuseUsageViaServe({
      child: notification.child,
      workspaceRoot: '/tmp',
      postTurnWaitMs: 0,
      now: () => NOW
    })
    expect(pushed.session?.usedPercent).toBe(7)
    expect(pushed.usageMetadata?.observedAtMs).toBe(NOW - 1_000)

    const staleOnly = createFakeServeChild({
      models: [{ modelId: 'muse-ember', providerId: 'muse' }],
      pushUsage: true,
      pushedUsage: old
    })
    expect(
      (
        await readMuseUsageViaServe({
          child: staleOnly.child,
          workspaceRoot: '/tmp',
          postTurnWaitMs: 0,
          now: () => NOW
        })
      ).status
    ).not.toBe('ok')
    const unicode = createFakeServeChild({
      models: [{ modelId: 'muse-ember', providerId: 'muse' }],
      pushUsage: true,
      pushedUsage: { ...fresh, tier: 'Équipe' },
      splitUtf8: true
    })
    expect(
      (await readMuseUsageViaServe({ child: unicode.child, workspaceRoot: '/tmp', now: () => NOW }))
        .planType
    ).toBe('Équipe')

    const changedAccount = createFakeServeChild({
      models: [{ modelId: 'muse-ember', providerId: 'muse' }],
      accountState: 'apiKey'
    })
    await readMuseUsageViaServe({
      child: changedAccount.child,
      workspaceRoot: '/tmp',
      now: () => NOW
    })
    expect(changedAccount.sent.some((message) => message.method === 'turn/start')).toBe(false)
    const notEnabled = createFakeServeChild({
      models: [{ modelId: 'muse-ember', providerId: 'muse' }],
      experimentalApi: false
    })
    await readMuseUsageViaServe({ child: notEnabled.child, workspaceRoot: '/tmp', now: () => NOW })
    expect(notEnabled.sent.some((message) => message.method === 'turn/start')).toBe(false)
    const switched = createFakeServeChild({
      models: [{ modelId: 'muse-ember', providerId: 'muse' }],
      changeAccountDuringSession: true
    })
    await readMuseUsageViaServe({ child: switched.child, workspaceRoot: '/tmp', now: () => NOW })
    expect(switched.sent.some((message) => message.method === 'turn/start')).toBe(false)
  })
})
