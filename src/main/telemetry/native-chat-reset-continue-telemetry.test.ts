import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import {
  NATIVE_CHAT_RESET_CONTINUE_BUCKETS,
  NATIVE_CHAT_RESET_CONTINUE_HELD_REASONS,
  nativeChatResetContinueSchema
} from '../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { Store } from '../persistence/loading-store/store'
import type { UsageLimitSweepDeps } from '../native-chat/agent-session-wire/recovery/structured-agent-session-host-background'
import type { HostUsageLimitCut } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { UsageLimitAccountScope } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-types'
import { validate } from './validator'
import { telemetryEventSampleRate } from './event-sampling'
import {
  bucketResetContinueMs,
  RESET_CONTINUE_HELD_MS
} from './native-chat-reset-continue-telemetry'

type CapturedMessage = {
  distinctId: string
  event: string
  properties: Record<string, unknown>
}

const fakeInstances: FakePostHog[] = []

class FakePostHog {
  optedOut = false
  captured: CapturedMessage[] = []
  constructor() {
    fakeInstances.push(this)
  }
  optOut = () => ((this.optedOut = true), Promise.resolve())
  optIn = () => ((this.optedOut = false), Promise.resolve())
  capture = (m: CapturedMessage) => void this.captured.push(m)
  on = () => () => {}
  flush = () => Promise.resolve()
  shutdown = () => Promise.resolve()
}

vi.mock('posthog-node', () => ({ PostHog: FakePostHog }))
vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.5.0', isPackaged: () => false }),
  hasAppEnvironment: () => true
}))
vi.mock('../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: vi.fn() })
}))
vi.mock('electron', () => ({ app: { isPackaged: false } }))

function makeStore(optedIn: boolean): Store {
  const settings: GlobalSettings = {
    ...getDefaultSettings('/home'),
    telemetry: {
      optedIn,
      installId: '11111111-1111-4111-8111-111111111111',
      existedBeforeTelemetryRelease: false
    }
  }
  const stub = {
    getActivityBarPosition: () => 'side',
    getSettings: () => settings,
    updateSettings: vi.fn(),
    getRepos: () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements only Store methods called by initTelemetry and track.
  return stub as unknown as Store
}

type SendResult = Awaited<ReturnType<UsageLimitSweepDeps['send']>>

function stubSendResult(result: unknown): SendResult {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test send stub returns only the ok/refusal shape read by sendUsageLimitContinue.
  return result as SendResult
}

describe('native_chat_reset_continue schema and sampling', () => {
  it('enforces strict closed enums, conditional props, and 10% sampling', () => {
    for (const bucket of NATIVE_CHAT_RESET_CONTINUE_BUCKETS) {
      expect(
        validate('native_chat_reset_continue', {
          provider: 'claude',
          bot: false,
          result: 'sent',
          bucket
        }).ok
      ).toBe(true)
    }
    for (const reason of NATIVE_CHAT_RESET_CONTINUE_HELD_REASONS) {
      expect(
        validate('native_chat_reset_continue', {
          provider: 'codex',
          bot: true,
          result: 'held',
          reason
        }).ok
      ).toBe(true)
    }
    expect(
      validate('native_chat_reset_continue', {
        provider: 'antigravity',
        bot: false,
        result: 'ended'
      }).ok
    ).toBe(true)

    // Disallows 'other' as a held reason, mismatched fields, and any PII keys.
    expect(
      nativeChatResetContinueSchema.safeParse({
        provider: 'claude',
        bot: false,
        result: 'held',
        reason: 'other'
      }).success
    ).toBe(false)
    expect(
      nativeChatResetContinueSchema.safeParse({
        provider: 'claude',
        bot: false,
        result: 'ended',
        reason: 'binding'
      }).success
    ).toBe(false)
    expect(
      nativeChatResetContinueSchema.safeParse({
        provider: 'claude',
        bot: false,
        result: 'sent',
        bucket: '<1m',
        reason: 'reading'
      }).success
    ).toBe(false)
    expect(
      nativeChatResetContinueSchema.safeParse({
        provider: 'claude',
        bot: false,
        result: 'held',
        reason: 'binding',
        sessionId: 'secret-session'
      }).success
    ).toBe(false)

    // Sampling rate is identical across sent, held, and ended so ratios stay unbiased.
    for (const props of [
      { provider: 'claude', bot: false, result: 'sent', bucket: '<1m' },
      { provider: 'claude', bot: false, result: 'held', reason: 'reading' },
      { provider: 'claude', bot: false, result: 'ended' }
    ]) {
      expect(
        telemetryEventSampleRate('native_chat_reset_continue', props, 0, () => undefined)
      ).toBe(0.1)
    }

    expect(bucketResetContinueMs(-100)).toBe('<1m')
    expect(bucketResetContinueMs(59_999)).toBe('<1m')
    expect(bucketResetContinueMs(60_000)).toBe('1-3m')
    expect(bucketResetContinueMs(179_999)).toBe('1-3m')
    expect(bucketResetContinueMs(180_000)).toBe('3-10m')
    expect(bucketResetContinueMs(599_999)).toBe('3-10m')
    expect(bucketResetContinueMs(600_000)).toBe('>10m')
  })
})

describe('native_chat_reset_continue sweep telemetry', () => {
  const CLEAR_ENV_VARS = [
    'ORCA_TELEMETRY_DISABLED',
    'DO_NOT_TRACK',
    'CI',
    'GITHUB_ACTIONS',
    'GITLAB_CI',
    'CIRCLECI',
    'TRAVIS',
    'BUILDKITE',
    'JENKINS_URL',
    'TEAMCITY_VERSION'
  ] as const

  beforeEach(() => {
    vi.resetModules()
    fakeInstances.length = 0
    vi.stubGlobal('ORCA_BUILD_IDENTITY', 'stable')
    vi.stubGlobal('ORCA_POSTHOG_WRITE_KEY', 'phc_test_key')
    vi.spyOn(Math, 'random').mockReturnValue(0.05)
    for (const envVar of CLEAR_ENV_VARS) {
      vi.stubEnv(envVar, '')
    }
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  async function initClient(optedIn = true) {
    const client = await import('./client')
    let runStart: (() => void) | undefined
    client.initTelemetry(makeStore(optedIn), (cb) => {
      runStart = cb
      return () => {}
    })
    runStart?.()
    await vi.waitFor(() => expect(fakeInstances).toHaveLength(1))
    return client
  }

  function resetEvents() {
    return (fakeInstances[0]?.captured ?? []).filter(
      (m) => m.event === 'native_chat_reset_continue'
    )
  }

  async function createRig(opts: {
    now: () => number
    enabled?: () => boolean
    sessions: Record<
      string,
      {
        provider?: string
        workspaceId?: string
        hostId?: string
        runtimeFence?: number
        open?: boolean
        asleep?: boolean
        cancel?: { turnItemId: string; resetsAt: number }
        cut: HostUsageLimitCut | null
      }
    >
    botHomes?: ReadonlySet<string>
    scope?: (provider: string) => UsageLimitAccountScope | undefined
    witness?: (provider: string) => string
    send?: UsageLimitSweepDeps['send']
    accountSwitch?: UsageLimitSweepDeps['accountSwitch']
  }) {
    const { StructuredAgentSessionUsageLimitContinue } =
      await import('../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue')
    const hostId = LOCAL_EXECUTION_HOST_ID
    const sessionMap = new Map<string, unknown>(Object.keys(opts.sessions).map((id) => [id, {}]))
    const hostStub = {
      store: {
        hostId,
        getRecord: (id: string) => {
          const s = opts.sessions[id]
          return s
            ? {
                sessionId: id,
                provider: s.provider ?? 'codex',
                location: {
                  executionHostId: s.hostId ?? hostId,
                  workspaceId: s.workspaceId ?? 'ws-secret',
                  wslDistro: null
                },
                accountHome: { variable: 'CODEX_HOME', path: '/Users/secret/.codex' },
                lease: s.runtimeFence === undefined ? undefined : { runtimeFence: s.runtimeFence },
                usageLimitContinueCancel: s.cancel
              }
            : null
        },
        listVisibleSessionIds: () =>
          Object.entries(opts.sessions)
            .filter(([, s]) => s.open !== false)
            .map(([id]) => id),
        listBackgroundSessionIds: () => [],
        isSessionTabVisible: (id: string) => opts.sessions[id]?.open !== false,
        isSessionInBackground: () => false,
        cancelUsageLimitContinue: vi.fn(),
        clearUsageLimitContinueCancel: vi.fn()
      },
      usageLimitAutoContinue: {
        isEnabled: () => opts.enabled?.() ?? true,
        isWorkspaceAsleep: (wsId: string) =>
          Object.values(opts.sessions).some(
            (s) => (s.workspaceId ?? 'ws-secret') === wsId && s.asleep === true
          ),
        subscribe: () => () => {},
        accountWitness: opts.witness,
        accountUsage: opts.scope ? async (p: string) => opts.scope!(p) : undefined
      },
      isBotHome: (wsId: string) => opts.botHomes?.has(wsId) === true,
      logger: { warn: vi.fn(), error: vi.fn() }
    }
    const deps: UsageLimitSweepDeps = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host stub supplies only the fields read by usage-limit continuation sweep.
      host: hostStub as unknown as UsageLimitSweepDeps['host'],
      sessions: sessionMap,
      readLoadedCut: async (id) => opts.sessions[id]?.cut ?? null,
      readSavedCut: async (id) => opts.sessions[id]?.cut ?? null,
      serialize: async (_id, run) => run(),
      send:
        opts.send ??
        (async (params) => {
          await params.beforeRun?.()
          return stubSendResult({ ok: true })
        }),
      publish: vi.fn(),
      accountSwitch: opts.accountSwitch,
      now: opts.now
    }
    return new StructuredAgentSessionUsageLimitContinue(deps)
  }

  it('emits sent once with latency bucket, bot flag, sample_rate, and no PII', async () => {
    const client = await initClient(true)
    const T0 = 1_800_000_000_000
    const RESETS = T0 + 60_000
    let now = T0
    const sessions = {
      'sess-secret-user': {
        provider: 'claude',
        workspaceId: 'ws-regular',
        runtimeFence: 1,
        cut: { turnItemId: 'turn-secret-1', turnEndedAt: T0, resetsAt: RESETS, chain: 0 }
      },
      'bot-group-member-secret': {
        provider: 'codex',
        workspaceId: 'ws-group',
        runtimeFence: 1,
        cut: { turnItemId: 'turn-secret-2', turnEndedAt: T0, resetsAt: RESETS, chain: 0 }
      }
    }
    const ctrl = await createRig({ now: () => now, sessions })
    // Before reset: nothing emitted.
    await ctrl.tick()
    expect(resetEvents()).toHaveLength(0)

    // 20s after reset: both sent in <1m bucket, once only across repeated ticks.
    now = RESETS + 20_000
    await ctrl.tick()
    await ctrl.tick()
    ctrl.dispose()

    const events = resetEvents()
    expect(events).toHaveLength(2)
    expect(events.map((e) => e.properties)).toEqual([
      expect.objectContaining({
        provider: 'claude',
        bot: false,
        result: 'sent',
        bucket: '<1m',
        sample_rate: 0.1
      }),
      expect.objectContaining({
        provider: 'codex',
        bot: true,
        result: 'sent',
        bucket: '<1m',
        sample_rate: 0.1
      })
    ])
    const serialized = JSON.stringify(events)
    for (const secret of [
      'sess-secret-user',
      'bot-group-member-secret',
      'turn-secret',
      '/Users/secret'
    ]) {
      expect(serialized).not.toContain(secret)
    }
    await client.shutdownTelemetry()
  })

  it('emits held with reading reason + finer debug log, then sent >10m if cleared later', async () => {
    const client = await initClient(true)
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const T0 = 1_800_000_000_000
    const RESETS = T0 + 60_000
    let now = T0
    let unknown = true
    const sessions: Parameters<typeof createRig>[0]['sessions'] = {
      'sess-secret-hold': {
        provider: 'codex',
        workspaceId: 'ws-bot-home',
        runtimeFence: 1,
        cut: { turnItemId: 'turn-secret-hold', turnEndedAt: T0, resetsAt: RESETS, chain: 0 }
      }
    }
    const scope = (): UsageLimitAccountScope => ({
      scope: 'codex:default',
      account: {
        key: 'acct-secret',
        refresh: () => false,
        read: () =>
          unknown
            ? {
                provider: 'codex',
                status: 'ok',
                updatedAt: RESETS + 1_000,
                session: {
                  usedPercent: 100,
                  resetsAt: null,
                  windowMinutes: 300,
                  resetDescription: null
                },
                weekly: null,
                error: null
              }
            : {
                provider: 'codex',
                status: 'ok',
                updatedAt: RESETS + RESET_CONTINUE_HELD_MS + 60_000,
                session: {
                  usedPercent: 0,
                  resetsAt: null,
                  windowMinutes: 300,
                  resetDescription: null
                },
                weekly: null,
                error: null
              }
      }
    })
    const ctrl = await createRig({
      now: () => now,
      sessions,
      botHomes: new Set(['ws-bot-home']),
      scope
    })

    // Observe before reset, then 10m after reset with unknown reset reading.
    await ctrl.tick()
    now = RESETS + RESET_CONTINUE_HELD_MS
    await ctrl.tick()
    await ctrl.tick()

    expect(resetEvents()).toHaveLength(1)
    expect(resetEvents()[0]?.properties).toMatchObject({
      provider: 'codex',
      bot: true,
      result: 'held',
      reason: 'reading'
    })
    expect(debugSpy).toHaveBeenCalledTimes(1)
    expect(debugSpy.mock.calls[0]?.[1]).toEqual({
      provider: 'codex',
      bot: true,
      reason: 'reading',
      detail: 'reading_unknown_reset'
    })
    expect(JSON.stringify(debugSpy.mock.calls)).not.toContain('sess-secret-hold')

    // Reading clears at +12m -> sends once with >10m bucket, no further events.
    unknown = false
    now = RESETS + RESET_CONTINUE_HELD_MS + 120_000
    await ctrl.tick()
    await ctrl.tick()
    ctrl.dispose()

    expect(resetEvents().map((e) => e.properties)).toEqual([
      expect.objectContaining({ result: 'held', reason: 'reading' }),
      expect.objectContaining({ result: 'sent', bucket: '>10m' })
    ])
    await client.shutdownTelemetry()
  })

  it('classifies all remaining held gates: switch_pending, binding, queue_or_busy, chain_limit, send_refused, not_eligible', async () => {
    const client = await initClient(true)
    vi.spyOn(console, 'debug').mockImplementation(() => {})
    const T0 = 1_800_000_000_000
    const RESETS = T0 + 60_000
    let now = T0

    const sessions: Parameters<typeof createRig>[0]['sessions'] = {
      's-chain': {
        runtimeFence: 1,
        cut: { turnItemId: 't-chain', turnEndedAt: T0, resetsAt: RESETS, chain: 5 }
      },
      's-binding': {
        runtimeFence: undefined,
        cut: { turnItemId: 't-bind', turnEndedAt: T0, resetsAt: RESETS, chain: 0 }
      },
      's-refused': {
        runtimeFence: 1,
        cut: { turnItemId: 't-ref', turnEndedAt: T0, resetsAt: RESETS, chain: 0 }
      },
      's-queue': {
        runtimeFence: 1,
        cut: { turnItemId: 't-q', turnEndedAt: T0, resetsAt: RESETS, chain: 0 }
      },
      's-not-elig': {
        runtimeFence: 1,
        cut: { turnItemId: 't-ne', turnEndedAt: RESETS + 10, resetsAt: RESETS, chain: 0 }
      },
      's-switch': {
        provider: 'claude',
        runtimeFence: 1,
        cut: { turnItemId: 't-sw', turnEndedAt: T0, resetsAt: RESETS, chain: 0 }
      }
    }

    const switchStub = {
      bind: () => {},
      clear: () => {},
      retain: () => {},
      begin: () => undefined,
      releaseSwitchedExcept: async () => {},
      releaseSwitched: async () => {},
      wasSwitched: () => false,
      isMoved: () => false,
      isSwitchedPending: (id: string) => id === 's-switch',
      confirmContinued: () => {},
      failSwitched: async () => {},
      holdsEnd: () => false,
      awaitSwitch: async () => null,
      active: () => true
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements only the accountSwitch methods read by sweep.
    const accountSwitch = switchStub as unknown as UsageLimitSweepDeps['accountSwitch']

    // Flip claude's witness only on the +10m pass so the T0 pass settles cleanly.
    let witnessCount = 0
    const ctrl = await createRig({
      now: () => now,
      sessions,
      accountSwitch,
      witness: (p) => (p === 'claude' && now >= RESETS ? `w-${++witnessCount}` : 'stable'),
      send: async (params) =>
        params.envelope.sessionId === 's-queue'
          ? stubSendResult({
              ok: false,
              refusal: {
                code: 'refused',
                message: 'busy',
                details: { reason: 'continuationSuperseded' }
              }
            })
          : stubSendResult({ ok: false, refusal: { code: 'refused', message: 'denied' } })
    })

    await ctrl.tick()
    now = RESETS + RESET_CONTINUE_HELD_MS
    await ctrl.tick()
    ctrl.dispose()

    const reasons = resetEvents()
      .filter((e) => e.properties.result === 'held')
      .map((e) => e.properties.reason)
      .sort()
    expect(reasons).toContain('chain_limit')
    expect(reasons).toContain('not_eligible')
    expect(reasons).toContain('switch_pending')
    expect(reasons).toContain('binding')
    expect(reasons).toContain('queue_or_busy')
    // Run s-refused cleanly in isolation to verify send_refused without 2/pass queue contention.
    fakeInstances[0]!.captured.length = 0
    now = T0
    const ctrlRefused = await createRig({
      now: () => now,
      sessions: {
        's-refused': {
          runtimeFence: 1,
          cut: { turnItemId: 't-ref', turnEndedAt: T0, resetsAt: RESETS, chain: 0 }
        }
      },
      send: async () =>
        stubSendResult({ ok: false, refusal: { code: 'refused', message: 'denied' } })
    })
    await ctrlRefused.tick()
    now = RESETS + RESET_CONTINUE_HELD_MS
    await ctrlRefused.tick()
    ctrlRefused.dispose()
    expect(resetEvents().map((e) => e.properties)).toEqual([
      expect.objectContaining({ result: 'held', reason: 'send_refused' })
    ])

    await client.shutdownTelemetry()
  })

  it('emits ended once when cancelled, closed, asleep, or replaced after reset; ignores pre-reset, foreign, restart, disabled, and opt-out', async () => {
    const client = await initClient(true)
    const T0 = 1_800_000_000_000
    const RESETS = T0 + 60_000
    let now = T0

    const sessions: Parameters<typeof createRig>[0]['sessions'] = {
      's-cancel': {
        runtimeFence: 1,
        cut: { turnItemId: 't1', turnEndedAt: T0, resetsAt: RESETS, chain: 0 }
      },
      's-close': {
        runtimeFence: 1,
        cut: { turnItemId: 't2', turnEndedAt: T0, resetsAt: RESETS, chain: 0 }
      },
      's-sleep': {
        runtimeFence: 1,
        workspaceId: 'ws-sleep',
        cut: { turnItemId: 't3', turnEndedAt: T0, resetsAt: RESETS, chain: 0 }
      },
      's-replace': {
        runtimeFence: 1,
        cut: { turnItemId: 't4', turnEndedAt: T0, resetsAt: RESETS, chain: 0 }
      },
      's-pre-cancel': {
        runtimeFence: 1,
        cut: { turnItemId: 't5', turnEndedAt: T0, resetsAt: RESETS, chain: 0 }
      },
      's-foreign': {
        hostId: 'ssh:remote',
        runtimeFence: 1,
        cut: { turnItemId: 't6', turnEndedAt: T0, resetsAt: RESETS, chain: 0 }
      }
    }
    const ctrl = await createRig({ now: () => now, sessions })
    await ctrl.tick()

    // Pre-reset cancellation emits nothing.
    sessions['s-pre-cancel'].cancel = { turnItemId: 't5', resetsAt: RESETS }
    await ctrl.tick()
    expect(resetEvents()).toHaveLength(0)

    // After reset (during 15s grace window): cancel, close, sleep, replace each emit one ended with no reason.
    now = RESETS + 5_000
    sessions['s-cancel'].cancel = { turnItemId: 't1', resetsAt: RESETS }
    sessions['s-close'].open = false
    sessions['s-sleep'].asleep = true
    sessions['s-replace'].cut = null
    await ctrl.tick()
    await ctrl.tick()
    ctrl.dispose()

    const ended = resetEvents()
    expect(ended).toHaveLength(4)
    for (const e of ended) {
      expect(e.properties.result).toBe('ended')
      expect(e.properties.reason).toBeUndefined()
      expect(e.properties.bucket).toBeUndefined()
    }

    // Restart after reset already passed: not counted as held.
    fakeInstances[0]!.captured.length = 0
    now = RESETS + RESET_CONTINUE_HELD_MS + 60_000
    const afterRestart = await createRig({
      now: () => now,
      sessions: {
        's-old': {
          runtimeFence: undefined,
          cut: { turnItemId: 't-old', turnEndedAt: T0, resetsAt: RESETS, chain: 0 }
        }
      }
    })
    await afterRestart.tick()
    afterRestart.dispose()
    expect(resetEvents()).toHaveLength(0)

    // Auto-continue disabled: emits nothing.
    now = T0
    const disabled = await createRig({
      now: () => now,
      enabled: () => false,
      sessions: {
        's-off': {
          runtimeFence: 1,
          cut: { turnItemId: 't-off', turnEndedAt: T0, resetsAt: RESETS, chain: 0 }
        }
      }
    })
    await disabled.tick()
    now = RESETS + RESET_CONTINUE_HELD_MS
    await disabled.tick()
    disabled.dispose()
    expect(resetEvents()).toHaveLength(0)
    await client.shutdownTelemetry()

    // Telemetry opted out: emits nothing.
    vi.resetModules()
    fakeInstances.length = 0
    const optedOutClient = await initClient(false)
    now = T0
    const optedOutCtrl = await createRig({
      now: () => now,
      sessions: {
        's-optout': {
          runtimeFence: 1,
          cut: { turnItemId: 't-optout', turnEndedAt: T0, resetsAt: RESETS, chain: 0 }
        }
      }
    })
    await optedOutCtrl.tick()
    now = RESETS + 20_000
    await optedOutCtrl.tick()
    optedOutCtrl.dispose()
    expect(resetEvents()).toHaveLength(0)
    await optedOutClient.shutdownTelemetry()
  })
})
