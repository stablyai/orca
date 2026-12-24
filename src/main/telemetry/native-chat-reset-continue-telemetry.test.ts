import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { nativeChatResetContinueSchema } from '../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import type { UsageLimitSweepDeps } from '../native-chat/agent-session-wire/recovery/structured-agent-session-host-background'
import type { HostUsageLimitCut } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { UsageLimitAccountScope } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-types'
import { UsageLimitAccountHolds } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'
import { UsageLimitColdCuts } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-cold-cuts'
import { StructuredAgentSessionUsageLimitContinue } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue'
import { sendUsageLimitContinue } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-send'
import { telemetryEventSampleRate } from './event-sampling'
import { RESET_CONTINUE_HELD_MS } from './native-chat-reset-continue-telemetry'

const { trackMock } = vi.hoisted(() => ({ trackMock: vi.fn() }))
vi.mock('./client', () => ({ track: trackMock }))

type SendRes = Awaited<ReturnType<UsageLimitSweepDeps['send']>>
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub returns only ok/refusal fields read by sendUsageLimitContinue.
const sendRes = (r: unknown): SendRes => r as SendRes
type Spec = {
  provider?: string
  ws?: string
  fence?: number
  open?: boolean
  cut: HostUsageLimitCut | null
}

const [T0, RESETS] = [1_800_000_000_000, 1_800_000_060_000]
const cutOf = (turnItemId: string, resetsAt = RESETS) => ({
  turnItemId,
  turnEndedAt: T0,
  resetsAt,
  chain: 0
})
const tracked = () =>
  trackMock.mock.calls.filter(([n]) => n === 'native_chat_reset_continue').map(([, p]) => p)
const summary = () => tracked().map((p) => `${p.result}:${p.reason ?? p.bucket ?? ''}:${p.bot}`)
const noop = () => {}

const mkScope = (
  key: string,
  get: () => { at: number; pct: number; wk?: number }
): UsageLimitAccountScope => ({
  scope: key,
  account: {
    key,
    refresh: () => false,
    read: () => {
      const { at, pct, wk } = get()
      return {
        provider: 'codex',
        status: 'ok',
        updatedAt: at,
        session: { usedPercent: pct, resetsAt: null, windowMinutes: 300, resetDescription: null },
        weekly: wk
          ? { usedPercent: 100, resetsAt: wk, windowMinutes: 10_080, resetDescription: null }
          : null,
        error: null
      }
    }
  }
})

function createRig(opts: {
  now: () => number
  sessions: Record<string, Spec>
  isBotHome?: (wsId: string) => boolean
  scope?: (path: string) => UsageLimitAccountScope | undefined
  witness?: (provider: string) => string
  send?: UsageLimitSweepDeps['send']
}) {
  const [hostId, warn] = [LOCAL_EXECUTION_HOST_ID, vi.fn()]
  const hostStub = {
    store: {
      hostId,
      getRecord: (id: string) => {
        const s = opts.sessions[id]
        return s
          ? {
              sessionId: id,
              provider: s.provider ?? 'codex',
              location: { executionHostId: hostId, workspaceId: s.ws ?? 'ws', wslDistro: null },
              accountHome: { variable: 'CODEX_HOME', path: `/secret/${id}` },
              lease: s.fence === undefined ? undefined : { runtimeFence: s.fence }
            }
          : null
      },
      listVisibleSessionIds: () =>
        Object.keys(opts.sessions).filter((id) => opts.sessions[id].open !== false),
      listBackgroundSessionIds: () => [],
      isSessionTabVisible: (id: string) => opts.sessions[id]?.open !== false,
      isSessionInBackground: () => false,
      cancelUsageLimitContinue: vi.fn(),
      clearUsageLimitContinueCancel: vi.fn()
    },
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => noop,
      accountWitness: opts.witness,
      accountUsage: opts.scope
        ? async (_p: string, h: { path?: string }) => opts.scope!(h.path ?? '')
        : undefined
    },
    isBotHome: opts.isBotHome ?? (() => false),
    logger: { warn, error: noop }
  }
  const deps: UsageLimitSweepDeps = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by the usage-limit sweep.
    host: hostStub as unknown as UsageLimitSweepDeps['host'],
    sessions: new Map(Object.keys(opts.sessions).map((id) => [id, {}])),
    readLoadedCut: async (id) => opts.sessions[id]?.cut ?? null,
    readSavedCut: async (id) => opts.sessions[id]?.cut ?? null,
    serialize: async (_id, run) => run(),
    send:
      opts.send ??
      (async (p) => (
        await p.beforeRun?.(),
        (opts.sessions[p.envelope.sessionId].cut = null),
        sendRes({ ok: true })
      )),
    publish: noop,
    now: opts.now
  }
  return { ctrl: new StructuredAgentSessionUsageLimitContinue(deps), deps, warn }
}

describe('native_chat_reset_continue telemetry', () => {
  beforeEach(() => trackMock.mockReset())

  it('records sent once per chat with bot flag, 10% sampling, and strict schema', async () => {
    const ok = (p: unknown) => nativeChatResetContinueSchema.safeParse(p).success
    expect(telemetryEventSampleRate('native_chat_reset_continue', {}, 0, () => undefined)).toBe(0.1)
    expect([
      ok({ provider: 'codex', bot: false, result: 'held', reason: 'reading_spent' }),
      ok({ provider: 'codex', bot: false, result: 'held', reason: 'reading' }),
      ok({ provider: 'codex', bot: false, result: 'held', reason: 'binding', id: 'x' })
    ]).toEqual([true, false, false])

    let now = T0
    const { ctrl } = createRig({
      now: () => now,
      sessions: {
        'sess-secret-user': { provider: 'claude', fence: 1, cut: cutOf('t1') },
        'bot-group-member-secret': { provider: 'codex', fence: 1, cut: cutOf('t2') }
      }
    })
    await ctrl.tick()
    now = RESETS + 20_000
    await ctrl.tick()
    await ctrl.tick()
    ctrl.dispose()
    expect(tracked()).toEqual([
      { provider: 'claude', bot: false, result: 'sent', bucket: '<1m' },
      { provider: 'codex', bot: true, result: 'sent', bucket: '<1m' }
    ])
    expect(JSON.stringify(tracked())).not.toContain('secret')
  })

  it('records distinct reading reasons + host log once held, then sent >10m, and preserves beforeRun gates', async () => {
    let [now, unknown, witness] = [T0, true, 'w1']
    const sessions: Record<string, Spec> = {
      's-unknown': { ws: 'ws-bot', fence: 1, cut: cutOf('t1') },
      's-spent': { fence: 1, cut: cutOf('t2') },
      's-bind': { provider: 'claude', fence: 1, cut: cutOf('t3') }
    }
    const { ctrl, warn } = createRig({
      now: () => now,
      sessions,
      isBotHome: (ws) => ws === 'ws-bot',
      witness: (p) => (p === 'claude' ? witness : 'stable'),
      scope: (p) =>
        p.endsWith('s-unknown')
          ? mkScope('u', () => ({
              at: unknown ? RESETS + 1_000 : RESETS + RESET_CONTINUE_HELD_MS + 60_000,
              pct: unknown ? 100 : 0
            }))
          : p.endsWith('s-spent')
            ? mkScope('s', () => ({ at: RESETS + 1_000, pct: 0, wk: RESETS + 86_400_000 }))
            : undefined,
      send: async (p) => {
        if (p.envelope.sessionId === 's-bind') {
          witness = `w-${now}`
        }
        await p.beforeRun?.()
        sessions[p.envelope.sessionId].cut = null
        return sendRes({ ok: true })
      }
    })
    await ctrl.tick()
    now = RESETS + 20_000
    await ctrl.tick()
    expect(summary()).toEqual([])
    now += RESET_CONTINUE_HELD_MS
    await ctrl.tick()
    expect(summary().sort()).toEqual([
      'held:binding:false',
      'held:reading_spent:false',
      'held:reading_unknown_reset:true'
    ])
    expect(warn).toHaveBeenCalledWith(
      'reset continue held',
      expect.objectContaining({
        scope: 'usage-limit-continue',
        sessionId: 's-unknown',
        reason: 'reading_unknown_reset'
      })
    )
    unknown = false
    now += 120_000
    await ctrl.tick()
    ctrl.dispose()
    expect(summary()).toContain('sent:>10m:true')
  })

  it('keeps hidden cuts alive until 10m or replacement, while ending closes immediately', async () => {
    let now = T0
    const ids = ['s-send', 's-refuse', 's-gone', 's-replace', 's-close', 's-pre']
    const sessions: Record<string, Spec> = Object.fromEntries(
      ids.map((id, i) => [id, { fence: 1, cut: cutOf(`t${i}`) }])
    )
    const { ctrl } = createRig({
      now: () => now,
      sessions,
      send: async (p) => {
        await p.beforeRun?.()
        if (p.envelope.sessionId === 's-refuse') {
          return sendRes({ ok: false, refusal: { code: 'refused', message: 'no' } })
        }
        sessions[p.envelope.sessionId].cut = null
        return sendRes({ ok: true })
      }
    })
    await ctrl.tick()
    now = T0 + 30_000
    sessions['s-pre'].cut = null
    await ctrl.tick()
    now = RESETS + 19_000
    ids.slice(0, 4).forEach((k) => (sessions[k].cut = null))
    sessions['s-close'].open = false
    await ctrl.tick()
    expect(summary()).toEqual(['ended::false'])
    now = RESETS + 29_000
    sessions['s-send'].cut = cutOf('t0')
    sessions['s-refuse'].cut = cutOf('t1')
    sessions['s-replace'].cut = {
      turnItemId: 't3-new',
      turnEndedAt: now,
      resetsAt: now + 86_400_000,
      chain: 0
    }
    await ctrl.tick()
    expect(summary()).toEqual(['ended::false', 'ended::false', 'sent:<1m:false'])
    now = RESETS + 19_000 + RESET_CONTINUE_HELD_MS
    await ctrl.tick()
    ctrl.dispose()
    expect(summary()).toEqual([
      'ended::false',
      'ended::false',
      'sent:<1m:false',
      'held:send_refused:false',
      'ended::false'
    ])
  })

  it('starts clocks on first pass after sleep across the reset and ignores passed resets', async () => {
    let now = T0
    const sessions = Object.fromEntries(
      [1, 2, 3, 4, 5].map((i) => [`s-${i}`, { fence: 1, cut: cutOf(`t-${i}`) }])
    )
    const { ctrl } = createRig({ now: () => now, sessions })
    await ctrl.tick()
    for (const dt of [8 * 3_600_000, 10_000, 10_000]) {
      now = now === T0 ? RESETS + dt : now + dt
      await ctrl.tick()
    }
    ctrl.dispose()
    expect(summary()).toEqual(Array.from({ length: 5 }, () => 'sent:<1m:false'))
    trackMock.mockReset()
    const late = createRig({ now: () => now, sessions: { 's-late': { cut: cutOf('t-late') } } })
    await late.ctrl.tick()
    now += RESET_CONTINUE_HELD_MS
    await late.ctrl.tick()
    late.ctrl.dispose()
    expect(summary()).toEqual([])
  })

  it('never stops or marks an accepted send when telemetry or bot lookup throws', async () => {
    let now = T0
    const sentIds: string[] = []
    trackMock.mockImplementation((n: string) => {
      if (n === 'native_chat_reset_continue') {
        throw new Error('boom')
      }
    })
    const sessions: Record<string, Spec> = { 's-1': { fence: 1, cut: cutOf('t1') } }
    const { ctrl, deps } = createRig({
      now: () => now,
      isBotHome: () => {
        throw new Error('bot boom')
      },
      sessions,
      send: async (p) => (
        await p.beforeRun?.(),
        sentIds.push(p.envelope.sessionId),
        (sessions[p.envelope.sessionId].cut = null),
        sendRes({ ok: true })
      )
    })
    await ctrl.tick()
    now = RESETS + 20_000
    await ctrl.tick()
    ctrl.dispose()
    expect(sentIds).toEqual(['s-1'])

    const [cut, holds, attempts, onAccepted] = [
      cutOf('t1'),
      new UsageLimitAccountHolds(),
      new Map(),
      vi.fn()
    ]
    sessions['s-1'].cut = cut
    await holds.attribute('s-1', deps.host, cut, now)
    const cold = new UsageLimitColdCuts({
      ...deps,
      logger: deps.host.logger,
      switchReset: (_i, c) => c,
      isOpen: () => true
    })
    await sendUsageLimitContinue({
      deps,
      holds,
      cold,
      attempts,
      eligible: (_i, c): c is typeof cut => Boolean(c),
      id: 's-1',
      cut,
      onAccepted,
      onResetGate: () => {
        throw new Error('gate boom')
      }
    })
    expect(onAccepted).toHaveBeenCalledTimes(1)
    expect(attempts.size).toBe(0)
  })
})
