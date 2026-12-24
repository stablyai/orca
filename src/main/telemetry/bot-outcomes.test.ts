import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import * as S from '../../shared/telemetry/schemas/telemetry-bot-outcome-schemas'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../bots/bot.test-fixture'
import * as adm from '../bots/bot-item-answer-admission'
import { handleBotItemAskPress } from '../bots/bot-item-ask-press'
import { scheduleConfirm, type DrainRuntime } from '../bots/bot-item-slack-drain-confirm'
import { drainDirtyPages } from '../bots/bot-item-slack-drain-step'
import { createBotProviderSwitchSync } from '../bots/bot-provider-switch-sync'
import { registerTelemetryHandlers } from '../ipc/telemetry'
import { commitProviderSwitchOnRecord } from '../native-chat/agent-session-wire/operations/structured-agent-session-provider-switch-commit'
import { failSwitch } from '../native-chat/agent-session-wire/operations/structured-agent-session-queued-target-resolution'
import type { Store } from '../persistence/loading-store/store'
import { InvalidArgumentError } from '../runtime/rpc/core'
import { appOpenedSettingProps } from './app-opened-setting-props'
import * as bc from './bot-cleanup-outcomes'
import * as bo from './bot-outcomes'
import { initTelemetry, shutdownTelemetry } from './client'
import { resetEventSamplingForSession } from './event-sampling'

vi.hoisted(() => {
  Object.assign(globalThis, { ORCA_BUILD_IDENTITY: 'stable', ORCA_POSTHOG_WRITE_KEY: 'phc_test' })
})
const captured: { event: string; properties: Record<string, unknown> }[] = []
const ipcHandlers = new Map<string, (...a: unknown[]) => unknown>()
let [captureThrow, settingsThrow] = [false, false]

vi.mock('posthog-node', () => ({
  PostHog: class {
    optOut = async () => {}
    optIn = async () => {}
    capture = (m: { event: string; properties: Record<string, unknown> }) => {
      if (captureThrow) {
        throw new Error('capture boom')
      }
      captured.push(m)
    }
    on = () => () => {}
    flush = async () => {}
    shutdown = async () => {}
  }
}))
vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  ipcMain: { handle: (c: string, f: (...a: unknown[]) => unknown) => void ipcHandlers.set(c, f) }
}))
vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.5.0', getPath: () => '/tmp' }),
  hasAppEnvironment: () => true
}))
vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: vi.fn() }) }))

const asStub = <T>(v: unknown): T =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub.
  v as T
const NOOP = async () => {}
const pick = (o: Record<string, unknown>, ks: string) => ks.split(',').map((k) => o[k])
const evs = (n: string) => captured.filter((m) => m.event === n).map((m) => m.properties)
const ok = (s: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) =>
  s.safeParse(v).success
const makeStore = (optedIn: boolean, extra: Partial<GlobalSettings> = {}) => {
  const installId = '11111111-1111-4111-8111-111111111111'
  const telemetry = { optedIn, installId, existedBeforeTelemetryRelease: false }
  let s: GlobalSettings = { ...getDefaultSettings('/home'), ...extra, telemetry }
  return asStub<Store>({
    getActivityBarPosition: () => 'side',
    getSettings: () => {
      if (settingsThrow) {
        throw new Error('settings boom')
      }
      return s
    },
    updateSettings: (p: Partial<GlobalSettings>) => ((s = { ...s, ...p }), s)
  })
}
async function startTelemetry(optedIn = true) {
  const fns: (() => void)[] = []
  const store = makeStore(optedIn)
  initTelemetry(store, (fn) => void fns.push(fn))
  fns[0]?.()
  await new Promise((r) => setTimeout(r, 0))
  return store
}

const SW = { surface: 'settings' as const, origin: 'desktop' as const, result: 'success' as const }
const CLN_B = { trigger: 'hourly', candidates: 1, removed: 0, archived: 0, kept: 1, failed: 0 }
const CLN = (o: Record<string, unknown> = {}) => ({
  ...CLN_B,
  keep_reason: 'bot_work_active',
  ...o
})
const CONV = { source: 'slack' as const, externalId: 'T1:C1:1700.1:UBOT1' }
const BOT_REF = { kind: 'bot' as const, botId: 'b1' }
const LINK = { ...CONV, bot: BOT_REF, sessionId: 'c1', paneKey: 'p1' }
const ORIGIN = { accountId: 'a1', hostId: 'h1', botId: 'b1', rootChatId: 'c1', ...CONV }
const [T, F, N, A1] = [() => true, () => false, () => null, () => 'a1']
const SLACK_B = Object.assign(
  { enabled: T, signedOut: F, cloudFeatures: N, runningTurn: N, sendOwedMail: NOOP },
  {
    hostAccountId: A1,
    accountId: A1,
    hostId: () => 'h1',
    bot: () => ({ id: 'b1', paused: false })
  },
  { linkOfChat: async () => LINK, itemSlackOrigin: async () => ORIGIN },
  { retryDelaysMs: [10, 10], confirmDelaysMs: [10] }
)
const ANS_A = { kind: 'item_answer' as const, expiresAt: 9_999, conversation: CONV, botId: 'b1' }
const ANS_B = { originConversation: CONV, cycle: 1, revision: 1, askEventId: 1, interactionId: 'i' }
const ACTOR = { userId: 'U1', role: 'owner' as const }
const ANS_C = { actor: ACTOR, answer: { mode: 'prose' as const, text: 'y' } }
const makeSlackFx = (status = 503, uid = 'u1') => {
  const itm = { uid, number: 1, ownerBotId: 'b1', chatId: 'c1', assigneeKind: null }
  const item = { ...itm, status: 'needs_you', title: 'Ask?', questionEvent: 1 }
  const ev = {
    id: 1,
    kind: 'commented',
    actor: { kind: 'bot', botId: 'b1', chatId: 'c1' },
    data: { text: 'Go?' }
  }
  const ask = { questions: [{ prompt: 'Go?', options: [{ label: 'Yes' }] }] }
  const fail = { ok: false, status, error: 'down', retryAfterMs: null }
  const sync = vi.fn<() => Promise<unknown>>(async () => fail)
  const it = { cycle: 1, revision: 1, ackedRevision: 0, state: 'open' as const, desiredEvent: 1 }
  const intent = { ...ORIGIN, itemUid: uid, ...it }
  const qRow = { ...ev, data: { text: 'Go?', ask } }
  const all = {
    ...SLACK_B,
    slackIntentsDirtyPage: async () => [intent],
    get: async () => item,
    events: async () => [ev],
    viewRows: async () => ({ items: [item], questions: { [uid]: qRow } }),
    ownerCommentByRequest: async (): Promise<number | null> => null,
    ownerComment: async (): Promise<{ uid: string; eventId: number; unchanged?: boolean }> => ({
      uid,
      eventId: 2
    }),
    sync,
    note: vi.fn(NOOP),
    changed: vi.fn(NOOP)
  }
  return { intent, sync, all, answer: { ...ANS_A, ...ANS_B, ...ANS_C, itemUid: uid } }
}
const makeRt = (deps: unknown, signal: AbortSignal, now = () => 1_000, extra = {}) => {
  const b = { deps, now, warn: NOOP, stale: F, signal: () => signal }
  const m = { retries: new Map(), receipts: new Map(), noted: new Set(), deferred: new Set() }
  return asStub<DrainRuntime>({ ...b, ...m, ...extra })
}
const drain = (rt: DrainRuntime, store: unknown, signal: AbortSignal) =>
  drainDirtyPages({ rt, store: asStub(store), accountId: 'a1', epoch: 0, signal }, 'h1', new Set())

beforeEach(() => {
  captured.length = 0
  ipcHandlers.clear()
  ;[captureThrow, settingsThrow] = [false, false]
  for (const k of ['DO_NOT_TRACK', 'ORCA_TELEMETRY_DISABLED', 'CI', 'GITHUB_ACTIONS']) {
    vi.stubEnv(k, '')
  }
  resetEventSamplingForSession()
})
afterEach(async () => (await shutdownTelemetry(), vi.unstubAllEnvs(), vi.restoreAllMocks()))

describe('bot outcome telemetry invariants', () => {
  it('enforces schemas, IPC spoofing block, opt-out, app_opened flags, and session caps', async () => {
    const mcA = { result: 'partial', candidates: 3, removed: 1, kept: 0, failed: 2 }
    const mcB = { reason: 'multiple', keep_reason: undefined, recheck_failed_count: 1 }
    const mc = CLN({ ...mcA, ...mcB, removal_failed_count: 1 })
    const z = { result: 'failed', candidates: 0, kept: 0, keep_reason: undefined }
    const pf0 = CLN({ ...z, reason: 'pass_failed' })
    const p = { operation: 'post', result: 'posted', posted_count: 1, failed_count: 0 }
    const pf = { ...p, result: 'failed', posted_count: 0 }
    const mp = {
      ...pf,
      failed_count: 2,
      reason: 'multiple',
      network_count: 1,
      rate_limited_count: 1
    }
    const ansF = { operation: 'answer', result: 'failed', reason: 'stale_question' }
    const badA = { ...ansF, deliveryId: 'x' }
    expect([
      ok(S.botAgentSwitchSchema, SW),
      ok(S.botAgentSwitchSchema, { ...SW, reason: 'save_failed' }),
      ok(S.botAgentSwitchSchema, { ...SW, botId: 'secret' }),
      ok(S.slackQuestionCardSchema, p),
      ok(S.slackQuestionCardSchema, mp),
      ok(S.slackQuestionCardSchema, { ...pf, failed_count: 1, reason: 'unauthorized' }),
      ok(S.slackQuestionCardSchema, badA),
      ok(S.botWorkspaceCleanupRunSchema, mc),
      ok(S.botWorkspaceCleanupRunSchema, CLN({ result: 'held' })),
      ok(S.botWorkspaceCleanupRunSchema, CLN({ result: 'held', keep_reason: undefined })),
      ok(S.botWorkspaceCleanupRunSchema, pf0),
      ok(S.botWorkspaceCleanupRunSchema, { ...pf0, reason: 'removal_failed' }),
      ok(S.botWorkspaceCleanupRunSchema, { ...mc, path: '/tmp/wt' })
    ]).toEqual([true, false, false, true, true, true, false, true, true, false, true, false, false])

    const store = await startTelemetry(true)
    registerTelemetryHandlers(store)
    const ipc = ipcHandlers.get('telemetry:track')!
    expect([
      ipc({}, 'bot_agent_switch', SW),
      ipc({}, 'slack_question_card', { operation: 'answer', result: 'answered' }),
      ipc({}, 'bot_workspace_cleanup_run', CLN({ result: 'held' })),
      captured.length
    ]).toEqual([false, false, false, 0])
    const pol = getDefaultSettings('/home').workspaceCleanupPolicy!
    const fk = 'slack_question_cards_enabled,bot_workspace_cleanup_enabled'
    const flags = (ex?: Partial<GlobalSettings>) =>
      pick({ ...appOpenedSettingProps(makeStore(true, ex).getSettings()) }, fk)
    const botWorkspaces = { enabled: false }
    const dis = {
      experimentalSlackQuestionCards: true,
      workspaceCleanupPolicy: { ...pol, botWorkspaces }
    }
    expect([flags(), flags(dis)]).toEqual([
      [false, true],
      [true, false]
    ])
    Array.from({ length: 6 }, () => bo.emit('bot_agent_switch', SW))
    Array.from({ length: 10 }, () => bo.reportSlackQuestionCardAnswered())
    expect([evs('bot_agent_switch').length, evs('slack_question_card').length]).toEqual([4, 8])
    resetEventSamplingForSession()
    expect([bo.emit('bot_agent_switch', SW), evs('bot_agent_switch').length]).toEqual([true, 5])
    await shutdownTelemetry()
    await startTelemetry(false)
    const offOk = bo.emit('bot_agent_switch', SW)
    await shutdownTelemetry()
    vi.stubEnv('DO_NOT_TRACK', '1')
    await startTelemetry(true)
    expect([offOk, bo.emit('bot_agent_switch', SW)]).toEqual([false, false])
  })

  it('fails closed on throwing consent, isolates post-write callbacks, and rechecks confirm obsolete', async () => {
    await startTelemetry(true)
    settingsThrow = true
    const { signal } = new AbortController()
    const fx = makeSlackFx(503)
    await expect(drain(makeRt(fx.all, signal), fx.all, signal)).resolves.toBeDefined()
    const bad = {
      ...fx.answer,
      deliveryId: 'd-b',
      originConversation: { ...CONV, externalId: 'x' }
    }
    expect(await adm.handleBotItemAnswerDelivery(asStub(fx.all), bad)).toEqual({
      outcome: 'refused',
      reason: 'invalid_origin'
    })
    const boom = () => Promise.reject(new Error('lookup boom'))
    await expect(bo.runSlackAnswerWithTelemetry('d-e', boom)).rejects.toThrow('lookup boom')
    const pp = bo.createSlackQuestionCardPostPass()
    expect([pp.notePosted('k1'), pp.flush()]).toEqual([0, false])

    settingsThrow = false
    const fx2 = makeSlackFx(503)
    fx2.all.changed = vi.fn(() => {
      throw new Error('ui boom')
    })
    const a1 = adm.handleBotItemAnswerDelivery(asStub(fx2.all), { ...fx2.answer, deliveryId: 'd1' })
    await expect(a1).rejects.toThrow('ui boom')
    const choice = { postId: 'item-ask:u1:1', index: 0 }
    const asker = { userId: 'U1', role: 'owner' as const }
    const pressIn = { botId: 'b1', link: LINK, deliveryId: 'd2', choice, asker }
    await expect(handleBotItemAskPress(asStub(fx2.all), asStub(pressIn))).rejects.toThrow('ui boom')
    expect(evs('slack_question_card').map((e) => e.result)).toEqual(['answered', 'answered'])

    captured.length = 0
    let acct = 'a1'
    const fires: (() => void)[] = []
    const fx3 = makeSlackFx(200)
    fx3.all.accountId = () => acct
    fx3.all.sync = vi.fn(async () => ({ ok: true, value: { status: 'failed', error: 'nope' } }))
    fx3.all.note = vi.fn(async () => void (acct = 'a2'))
    const setTimer = (fn: () => void) => (fires.push(fn), { cancel: () => {} })
    const t3 = { setTimer, confirmTimers: new Map(), confirmGen: new Map() }
    const rt3 = makeRt(fx3.all, signal, () => 1_000, t3)
    const c3 = asStub<Parameters<typeof scheduleConfirm>[0]>({
      rt: rt3,
      store: fx3.all,
      accountId: 'a1',
      epoch: 0,
      signal
    })
    scheduleConfirm(c3, asStub(fx3.intent), 1, asStub({ state: 'open' }), 0)
    fires[0]?.()
    await new Promise((r) => setTimeout(r, 10))
    expect(evs('slack_question_card')).toHaveLength(0)
  })

  it('gates cleanup before row reads, bounds held digest, tracks first-pass holds, pass_failed, and aborts', async () => {
    const tr = bc.createBotWorkspaceCleanupTracker()
    const run = (
      kept: { worktreeId: string; reason?: string; keepCause?: string }[],
      fail = false
    ) => tr('hourly', undefined, [], [], fail, false, kept)
    const assertZero = (n: number) => {
      let r = 0
      const g = (v: string) => () => ((r += 1), v)
      const rems = Array.from({ length: n }, () =>
        Object.defineProperty({}, 'reason', { get: g('bot-workspace') })
      )
      const res = Array.from({ length: n }, (_, i) => ({
        ref: Object.defineProperty({}, 'worktreeId', { get: g(`wt-${i}`) }),
        get reason() {
          return ((r += 1), 'bot-workspace')
        },
        outcome: { outcome: 'kept', keepCause: 'bot-work-active' }
      }))
      tr('hourly', undefined, asStub(rems), asStub(res), false, false, [])
      expect(r).toBe(0)
    }
    assertZero(100)
    assertZero(1_000)
    await startTelemetry(false)
    assertZero(1_000)
    await shutdownTelemetry()

    await startTelemetry(true)
    const k1 = { worktreeId: 'k1', keepCause: 'bot-storage-unverified' }
    const k2 = { worktreeId: 'k2', reason: 'bot-workspace', keepCause: 'git-unknown' }
    const nb = { worktreeId: 'nb', reason: 'merged', keepCause: 'open-pr' }
    captureThrow = true
    run([k1, k2, nb])
    captureThrow = false
    run([k1, k2, nb])
    run([k2, k1])
    const ce = () => evs('bot_workspace_cleanup_run')
    expect([ce().length, pick(ce()[0]!, 'result,candidates,kept,keep_reason')]).toEqual([
      1,
      ['held', 2, 2, 'multiple']
    ])
    resetEventSamplingForSession()
    run([k1])
    run([], true)
    run([k2])
    const e2 = pick(ce()[2]!, 'result,candidates,failed,reason,keep_reason')
    expect([ce()[1]!.keep_reason, e2]).toEqual([
      'bot_storage_unverified',
      ['failed', 0, 0, 'pass_failed', undefined]
    ])

    const ab = bc.tagCleanupFailure({ outcome: 'failed', error: 'aborted' }, 'aborted')
    const row = (id: string, outcome: { outcome: string; error?: string }) => ({
      ref: { worktreeId: id },
      reason: 'bot-workspace',
      outcome
    })
    tr('hourly', undefined, [{ reason: 'bot-workspace' }], [row('ab', ab)], false, true)
    expect(ce()).toHaveLength(4)

    const f1 = bc.tagCleanupFailure({ outcome: 'failed', error: 'recheck' }, 'recheck_failed')
    const f2 = bc.tagCleanupFailure({ outcome: 'failed', error: 'unconf' }, 'checkout_unconfirmed')
    expect(Object.keys(f1)).toEqual(['outcome', 'error'])
    const ok202 = Array.from({ length: 202 }, (_, i) => row(`r-${i}`, { outcome: 'removed' }))
    const rems = Array.from({ length: 206 }, () => ({ reason: 'bot-workspace' }))
    const rows = [...ok202, row('f1', f1), row('f2', f2), row('ab2', ab)]
    tr('startup', undefined, rems, rows, true, false)
    const ks =
      'trigger,result,candidates,removed,failed,reason,recheck_failed_count,checkout_unconfirmed_count,pass_failed_count'
    const exp5 = ['startup', 'partial', 205, 202, 3, 'multiple', 1, 1, 1]
    expect(pick(ce()[4]!, ks)).toEqual(exp5)
    assertZero(1_000)
  })

  it('stages Slack dedupe until enqueue succeeds, reports HTTP 401 once, and dedupes retries/answers', async () => {
    await startTelemetry(true)
    const [p1, p2] = [bo.createSlackQuestionCardPostPass(), bo.createSlackQuestionCardPostPass()]
    p1.notePosted('stage-1')
    expect(p1.flush(false)).toBe(false)
    p2.notePosted('stage-1')
    expect(p2.flush(true)).toBe(true)
    captureThrow = true
    expect(bo.reportSlackQuestionCardAnswerFailed('bot_paused', 'del-r')).toBe(false)
    captureThrow = false
    const rFail = () => bo.reportSlackQuestionCardAnswerFailed('bot_paused', 'del-r')
    expect([rFail(), rFail()]).toEqual([true, false])

    const { signal } = new AbortController()
    const fx401 = makeSlackFx(401, 'u401')
    const rt401 = makeRt(fx401.all, signal)
    for (let i = 0; i < 3; i += 1) {
      await drain(rt401, fx401.all, signal)
    }
    const n401 = evs('slack_question_card').filter((e) => e.reason === 'unauthorized').length
    expect([fx401.sync.mock.calls.length, n401]).toEqual([3, 1])

    const fx = makeSlackFx(503, 'u503')
    let now = 1_000
    const reqs: (number | null)[] = [99, null, null]
    const outs = [
      { uid: 'u503', eventId: 2, unchanged: true },
      { uid: 'u503', eventId: 3 }
    ]
    fx.all.ownerCommentByRequest = async () => reqs.shift() ?? null
    fx.all.ownerComment = async () => outs.shift()!
    const rt = makeRt(fx.all, signal, () => now)
    for (const dt of [100, 100, 100]) {
      now += dt
      await drain(rt, fx.all, signal)
    }
    for (const deliveryId of ['d-dup', 'd-replay', 'd-fresh']) {
      await adm.handleBotItemAnswerDelivery(asStub(fx.all), { ...fx.answer, deliveryId })
    }
    const sl = evs('slack_question_card')
    const cnt = (k: string, v: string) => sl.filter((e) => e[k] === v).length
    expect([
      fx.sync.mock.calls.length,
      cnt('reason', 'service_error'),
      cnt('result', 'answered')
    ]).toEqual([3, 1, 1])
  })

  it('tracks only owner Home Chat composer switches, excludes connector/side-chat, and isolates post-commit throws', async () => {
    await startTelemetry(true)
    const bCfg = { id: 'bot-1', agent: 'claude' as const, folderWorkspaceId: 'home-bot-1' }
    const bot = makeTestBot({ ...bCfg, chatSessionId: 'owner-home', chatAgent: 'claude' })
    const wsId = folderWorkspaceKey(bot.folderWorkspaceId)
    let homeThrows = false
    const setHome = () =>
      homeThrows ? Promise.reject(new Error('home boom')) : Promise.resolve(bot)
    const onSw = createBotProviderSwitchSync({
      botOfRecord: (r) => (r.location.workspaceId === wsId ? bot : null),
      bots: { setHome }
    })
    type CArgs = Parameters<typeof commitProviderSwitchOnRecord>
    const loc = { workspaceId: wsId }
    const U = () => undefined
    const makeCtx = (o: { upd?: boolean; post?: boolean; sub?: Record<string, unknown> }) => {
      const upd = (sessionId: string, m: { commit?: { provider: string } }) => {
        if (o.upd) {
          return Promise.reject(new Error('upd boom'))
        }
        const provider = m.commit?.provider ?? 'codex'
        return Promise.resolve({
          sessionId,
          provider,
          location: loc,
          lease: { runtimeFence: 2 },
          options: {}
        })
      }
      const store = { getRecord: U, getConversation: U, updateRecord: upd }
      const continuationContext = async () => ({ hasConversationHistory: false })
      const reads = { itemBody: async () => o.sub, continuationContext }
      const pauses = async () => (o.post ? [{ reason: 'failed', usageLimit: true }] : [])
      const write = () =>
        o.post ? Promise.reject(new Error('post boom')) : Promise.resolve({ value: 1 })
      const journal = { reads, queuedMessages: { pauses }, resolveDispatch: NOOP, write }
      const deps = { store, onProviderSwitched: onSw, agents: [] }
      return {
        ctx: asStub<CArgs[0]>({ deps, now: () => 1_000, publish: NOOP, publishWorkChanged: NOOP }),
        session: asStub<CArgs[2]>({ journal, params: { envelope: { clientOperationId: 'op' } } })
      }
    }
    const rec = (sessionId: string) =>
      asStub<CArgs[3]>({ sessionId, provider: 'claude', location: loc, lease: { runtimeFence: 1 } })
    const home = { variable: 'CODEX_HOME', path: '/codex' }
    const commit = (c: ReturnType<typeof makeCtx>, sid: string, ex = {}) => {
      const t = asStub<CArgs[4]>({
        provider: 'codex',
        accountHome: home,
        clientMessageId: 'm1',
        ...ex
      })
      return commitProviderSwitchOnRecord(c.ctx, sid, c.session, rec(sid), t)
    }
    const subRef = asStub<Parameters<typeof failSwitch>[4]>({
      clientMessageId: 'm1',
      queuedMessageId: 'q1',
      targetSelection: { agent: 'codex' }
    })
    const refuse = (c: ReturnType<typeof makeCtx>, sid: string, cause: 'noAccount' | 'approvals') =>
      failSwitch(asStub(c.ctx), sid, asStub(c.session), rec(sid), subRef, 'codex', cause)

    const s0 = { kind: 'message', origin: 'connector' }
    const cConn = makeCtx({ sub: s0 })
    await commit(cConn, 'slack-thread-1')
    await commit(cConn, 'owner-home', { reason: 'default-follow' })
    await refuse(cConn, 'owner-home', 'noAccount')
    const cSide = makeCtx({ sub: { kind: 'message', typedBy: { by: 'host' } } })
    await commit(cSide, 'side-chat')
    await refuse(cSide, 'side-chat', 'approvals')
    expect(evs('bot_agent_switch')).toHaveLength(0)

    await expect(commit(makeCtx({ post: true }), 'owner-home')).rejects.toThrow('post boom')
    expect(evs('bot_agent_switch')).toHaveLength(0)
    const upBad = commit(makeCtx({ upd: true }), 'owner-home', { typedBy: { by: 'host' } })
    await expect(upBad).rejects.toThrow('upd boom')

    const cHome = makeCtx({ sub: { kind: 'message', typedBy: { by: 'device', phone: 'p1' } } })
    await commit(cHome, 'owner-home')
    homeThrows = true
    await commit(cHome, 'owner-home', { typedBy: { by: 'host' } })
    homeThrows = false
    await refuse(cHome, 'owner-home', 'approvals')
    const swRows = () => evs('bot_agent_switch').map((e) => pick(e, 'surface,origin,result,reason'))
    expect(swRows()).toEqual([
      ['composer', 'desktop', 'failed', 'provider_commit_failed'],
      ['composer', 'mobile', 'success', undefined],
      ['composer', 'desktop', 'failed', 'home_sync_failed'],
      ['composer', 'mobile', 'failed', 'approvals']
    ])

    resetEventSamplingForSession()
    captured.length = 0
    const sw = bo.createBotUpdateSwitchTracker('settings', false, { caller: { kind: 'desktop' } })
    sw.onStage({ kind: 'requested' })
    expect(() => sw.onFail(new InvalidArgumentError('bad'))).toThrow('bad')
    expect(() => sw.onFail(new Error('io'))).toThrow('io')
    for (const s of ['superseded', 'synced', 'host_unavailable'] as const) {
      sw.onSynced(s)
    }
    expect(swRows()).toEqual([
      ['settings', 'desktop', 'failed', 'invalid_setup'],
      ['settings', 'desktop', 'failed', 'save_failed'],
      ['settings', 'desktop', 'success', undefined],
      ['settings', 'desktop', 'failed', 'host_unavailable']
    ])
  })
})
