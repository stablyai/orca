import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import * as S from '#shared/telemetry/schemas/telemetry-bot-outcome-schemas'
import { botItemRestoreOutcomeSchema } from '#shared/telemetry/schemas/telemetry-native-feature-event-schemas'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getDefaultWorkspaceCleanupRules } from '#shared/workspace-cleanup/workspace-cleanup-policy'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import * as adm from '../bots/items/bot-item-answer-admission'
import { handleBotItemAskPress } from '../bots/items/bot-item-ask-press'
import { scheduleConfirm, type DrainRuntime } from '../bots/items/bot-item-slack-drain-confirm'
import { drainDirtyPages } from '../bots/items/bot-item-slack-drain-step'
import { createBotProviderSwitchSync } from '../bots/chats/bot-provider-switch-sync'
import { registerTelemetryHandlers } from '../ipc/telemetry'
import { commitProviderSwitchOnRecord } from '../native-chat/agent-session-wire/operations/structured-agent-session-provider-switch-commit'
import { failSwitch } from '../native-chat/agent-session-wire/operations/structured-agent-session-queued-target-resolution'
import type { Store } from '../persistence/loading-store/store'
import { InvalidArgumentError } from '../runtime/rpc/core'
import { WorkspaceCleanupRunner } from '../workspaces/cleanup/workspace-cleanup-runner'
import { appOpenedSettingProps } from './app-opened-setting-props'
import * as bc from './bot-cleanup-outcomes'
import * as bo from './bot-outcomes'
import { initTelemetry, shutdownTelemetry } from './client'
import {
  reportChatHistoryCleanupRun,
  type ChatHistoryCleanupTelemetry
} from './deleted-chats-telemetry'
import { resetEventSamplingForSession, telemetryEventSampleRate } from './event-sampling'
vi.hoisted(() =>
  Object.assign(globalThis, { ORCA_BUILD_IDENTITY: 'stable', ORCA_POSTHOG_WRITE_KEY: 'phc_test' })
)
const captured: { event: string; properties: Record<string, unknown> }[] = []
const ipcHandlers = new Map<string, (...a: unknown[]) => unknown>()
let [captureThrow, settingsThrow] = [false, false]
const NOOP = async () => {}
vi.mock('posthog-node', () => ({
  PostHog: class {
    optOut = NOOP
    optIn = NOOP
    flush = NOOP
    shutdown = NOOP
    on = () => () => {}
    capture = (m: { event: string; properties: Record<string, unknown> }) => {
      if (captureThrow) {
        throw new Error('capture boom')
      }
      captured.push(m)
    }
  }
}))
vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  ipcMain: { handle: (c: string, f: (...a: unknown[]) => unknown) => void ipcHandlers.set(c, f) }
}))
vi.mock('#shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.5.0', getPath: () => '/tmp' }),
  hasAppEnvironment: () => true
}))
vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: vi.fn() }) }))
const asStub = <T>(v: unknown): T =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub.
  v as T
const O = Object.assign
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b)
const rej = (m: string) => () => Promise.reject(new Error(m))
const pick = (o: Record<string, unknown>, ks: string) => ks.split(',').map((k) => o[k])
const evs = (n: string) => captured.filter((m) => m.event === n).map((m) => m.properties)
const ok = (s: { safeParse: (v: unknown) => { success: boolean } }, xs: unknown[]) =>
  xs.map((v) => +s.safeParse(v).success)
const makeStore = (optedIn: boolean, extra: Partial<GlobalSettings> = {}) => {
  const id = '11111111-1111-4111-8111-111111111111'
  const telemetry = { optedIn, installId: id, existedBeforeTelemetryRelease: false }
  let s: GlobalSettings = { ...getDefaultSettings('/home'), ...extra, telemetry }
  const getSettings = () => {
    if (settingsThrow) {
      throw new Error('settings boom')
    }
    return s
  }
  const updateSettings = (p: Partial<GlobalSettings>) => ((s = { ...s, ...p }), s)
  return asStub<Store>({ getActivityBarPosition: () => 'side', getSettings, updateSettings })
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
const CLN = (o: Record<string, unknown> = {}) => O({ ...CLN_B, keep_reason: 'bot_work_active' }, o)
const CONV = { source: 'slack' as const, externalId: 'T1:C1:1700.1:UBOT1' }
const LINK = { ...CONV, bot: { kind: 'bot' as const, botId: 'b1' }, sessionId: 'c1', paneKey: 'p1' }
const ORIGIN = { accountId: 'a1', hostId: 'h1', botId: 'b1', rootChatId: 'c1', ...CONV }
const [T, F, N, A1] = [() => true, () => false, () => null, () => 'a1']
const SLACK_B = O(
  { enabled: T, signedOut: F, cloudFeatures: N, runningTurn: N, sendOwedMail: NOOP },
  { hostAccountId: A1, accountId: A1, knownAccountId: A1, hostId: () => 'h1' },
  { bot: () => ({ id: 'b1', paused: false }), linkOfChat: async () => LINK },
  { itemSlackOrigin: async () => ORIGIN, retryDelaysMs: [10, 10], confirmDelaysMs: [10] }
)
const ACT = { userId: 'U1', role: 'owner' as const }
const ANS_BASE = O(
  { kind: 'item_answer' as const, expiresAt: 9_999, conversation: CONV, botId: 'b1' },
  { originConversation: CONV, cycle: 1, revision: 1, askEventId: 1, interactionId: 'i' },
  { actor: ACT, answer: { mode: 'prose' as const, text: 'y' } }
)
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
  type OwnRes = Promise<{ uid: string; eventId: number; unchanged?: boolean }>
  const all = O(
    { ...SLACK_B, sync, note: vi.fn(NOOP), changed: vi.fn(NOOP) },
    { slackIntentsDirtyPage: async () => [intent], slackIntentsForItem: async () => [intent] },
    { existingStore: async () => all, get: async () => item, events: async () => [ev] },
    { viewRows: async () => ({ items: [item], questions: { [uid]: qRow } }) },
    { ownerCommentByRequest: async (): Promise<number | null> => null },
    { titleWhen: async () => item.title },
    { ownerComment: async (): OwnRes => ({ uid, eventId: 2 }) }
  )
  return { intent, sync, all, answer: { ...ANS_BASE, itemUid: uid } }
}
const makeRt = (deps: unknown, signal: AbortSignal, now = () => 1_000, extra = {}) => {
  const b = { deps, now, warn: NOOP, stale: F, signal: () => signal }
  const m = { retries: new Map(), receipts: new Map(), noted: new Set(), deferred: new Set() }
  return asStub<DrainRuntime>(O(b, m, extra))
}
const drain = (rt: DrainRuntime, store: unknown, signal: AbortSignal) =>
  drainDirtyPages({ rt, store: asStub(store), accountId: 'a1', epoch: 0, signal }, 'h1', new Set())
async function runCleanupFailPass(tmp: string, botRule: boolean, hasBot: boolean, flip = false) {
  const def = getDefaultWorkspaceCleanupRules()
  const mkPol = (on: boolean) => ({
    ...def,
    botWorkspaces: { enabled: on },
    merged: { enabled: !on }
  })
  const repo = { id: 'r1', path: tmp, displayName: 'r1', badgeColor: '#0', addedAt: 0 }
  const s = { ...getDefaultSettings('/home'), workspaceCleanupPolicy: mkPol(botRule) }
  const [bots, getRepos] = [hasBot ? [makeTestBot({ id: 'b1' })] : [], vi.fn(() => [repo])]
  const st = O({ getRepos, getProjects: () => [] }, { getBots: () => bots, getSettings: () => s })
  const onEvs = new Set<(e: unknown) => void>()
  const onScan = () => {
    if (flip) {
      s.workspaceCleanupPolicy = mkPol(!botRule)
      onEvs.forEach((fn) => fn({ type: 'settingsChanged', keys: ['workspaceCleanupPolicy'] }))
    }
    getRepos.mockClear()
    return rej('scan broke')()
  }
  const rt = O(
    {},
    {
      parts: {
        commands: { hostPRCache: null },
        events: {
          clientEvents: {
            on: (fn: (e: unknown) => void) => (onEvs.add(fn), () => void onEvs.delete(fn))
          },
          notifyWorkspaceCleanupRunFinished: () => {}
        },
        overview: { getWorktreePs: onScan }
      }
    }
  )
  const rnr = new WorkspaceCleanupRunner({
    runtime: asStub(rt),
    store: asStub(st),
    historyDirectory: tmp
  })
  rnr.start()
  try {
    await asStub<{ execute: (t: 'hourly') => Promise<unknown> }>(rnr).execute('hourly')
    expect(getRepos).toHaveBeenCalledTimes(0)
  } finally {
    rnr.stop()
  }
}
beforeEach(() => {
  captured.length = 0
  ipcHandlers.clear()
  ;[captureThrow, settingsThrow] = [false, false]
  ;['DO_NOT_TRACK', 'ORCA_TELEMETRY_DISABLED', 'CI', 'GITHUB_ACTIONS'].forEach((k) =>
    vi.stubEnv(k, '')
  )
  resetEventSamplingForSession()
})
afterEach(async () => (await shutdownTelemetry(), vi.unstubAllEnvs(), vi.restoreAllMocks()))
describe('bot outcome telemetry invariants', () => {
  it('enforces schemas, IPC spoofing block, opt-out, app_opened flags, and session caps', async () => {
    const mcA = { result: 'partial', candidates: 3, removed: 1, kept: 0, failed: 2 }
    const mcB = { reason: 'multiple', keep_reason: undefined, recheck_failed_count: 1 }
    const mc = CLN({ ...mcA, ...mcB, removal_failed_count: 1 })
    const pfZ = { result: 'failed', candidates: 0, kept: 0, keep_reason: undefined }
    const pf0 = CLN({ ...pfZ, reason: 'pass_failed' })
    const p = { operation: 'post', result: 'posted', posted_count: 1, failed_count: 0 }
    const pf = { ...p, result: 'failed', posted_count: 0 }
    const mp = O(
      { ...pf, failed_count: 2, reason: 'multiple' },
      { network_count: 1, rate_limited_count: 1 }
    )
    const aBad = O(
      { operation: 'answer', result: 'failed' },
      { reason: 'stale_question', deliveryId: 'x' }
    )
    const p401 = { ...pf, failed_count: 1, reason: 'unauthorized' }
    const [h0, h1] = [CLN({ result: 'held' }), CLN({ result: 'held', keep_reason: undefined })]
    const cln = [mc, h0, h1, pf0, { ...pf0, reason: 'removal_failed' }, { ...mc, path: '/tmp/wt' }]
    const swC = [SW, { ...SW, reason: 'save_failed' }, { ...SW, botId: 's' }]
    const got = [
      ...ok(S.botAgentSwitchSchema, swC),
      ...ok(S.slackQuestionCardSchema, [p, mp, p401, aBad]),
      ...ok(S.botWorkspaceCleanupRunSchema, cln)
    ]
    eq(got, [1, 0, 0, 1, 1, 1, 0, 1, 1, 0, 1, 0, 0])
    const store = await startTelemetry(true)
    const { ipcMain } = await import('electron')
    registerTelemetryHandlers(store, { registrar: ipcMain })
    const ipc = ipcHandlers.get('telemetry:track')!
    const ansOk = { operation: 'answer', result: 'answered' }
    const iR = [
      ipc({}, 'bot_agent_switch', SW),
      ipc({}, 'slack_question_card', ansOk),
      ipc({}, 'bot_workspace_cleanup_run', h0),
      captured.length
    ]
    eq(iR, [false, false, false, 0])
    const pol = getDefaultSettings('/home').workspaceCleanupPolicy!
    const fk = 'bot_workspace_cleanup_enabled'
    const flags = (ex?: Partial<GlobalSettings>) =>
      pick({ ...appOpenedSettingProps(makeStore(true, ex).getSettings()) }, fk)
    const bOff = { botWorkspaces: { enabled: false } }
    const dis = {
      workspaceCleanupPolicy: { ...pol, ...bOff }
    }
    eq(flags(), [true])
    eq(flags(dis), [false])
    Array.from({ length: 6 }, () => bo.emit('bot_agent_switch', SW))
    Array.from({ length: 10 }, () => bo.reportSlackQuestionCardAnswered())
    eq([evs('bot_agent_switch').length, evs('slack_question_card').length], [4, 8])
    resetEventSamplingForSession()
    eq([bo.emit('bot_agent_switch', SW), evs('bot_agent_switch').length], [true, 5])
    await shutdownTelemetry()
    await startTelemetry(false)
    const offOk = bo.emit('bot_agent_switch', SW)
    await shutdownTelemetry()
    vi.stubEnv('DO_NOT_TRACK', '1')
    await startTelemetry(true)
    eq([offOk, bo.emit('bot_agent_switch', SW)], [false, false])
  })
  it('fails closed on throwing consent, isolates post-write callbacks, and rechecks confirm obsolete', async () => {
    await startTelemetry(true)
    settingsThrow = true
    const { signal } = new AbortController()
    const fx = makeSlackFx(503)
    await expect(drain(makeRt(fx.all, signal), fx.all, signal)).resolves.toBeDefined()
    const bad = O(
      { ...fx.answer, deliveryId: 'd-b' },
      { originConversation: { ...CONV, externalId: 'x' } }
    )
    const badRes = await adm.handleBotItemAnswerDelivery(asStub(fx.all), bad)
    eq(badRes, { outcome: 'refused', reason: 'invalid_origin' })
    await expect(bo.runSlackAnswerWithTelemetry('d-e', rej('lookup boom'))).rejects.toThrow(
      'lookup boom'
    )
    const pp = bo.createSlackQuestionCardPostPass()
    eq([pp.notePosted('k1'), pp.flush()], [0, false])
    settingsThrow = false
    const fx2 = makeSlackFx(503)
    fx2.all.changed = vi.fn(() => {
      throw new Error('ui boom')
    })
    const [a1, ch] = [
      adm.handleBotItemAnswerDelivery(asStub(fx2.all), { ...fx2.answer, deliveryId: 'd1' }),
      { postId: 'item-ask:u1:1', index: 0 }
    ]
    await expect(a1).rejects.toThrow('ui boom')
    const pressIn = { botId: 'b1', link: LINK, deliveryId: 'd2', choice: ch, asker: ACT }
    await expect(handleBotItemAskPress(asStub(fx2.all), asStub(pressIn))).rejects.toThrow('ui boom')
    const res2 = evs('slack_question_card').map((e) => e.result)
    eq(res2, ['answered', 'answered'])
    captured.length = 0
    let [acct, st] = ['a1', 'open']
    const [fx3, acctSpy] = [makeSlackFx(200), vi.fn(() => acct)]
    const intents = vi.fn(async () => [{ ...fx3.intent, state: st }])
    const fSync = async () => ({ ok: true, value: { status: 'failed', error: 'nope' } })
    O(fx3.all, { accountId: acctSpy, knownAccountId: () => acct, sync: fSync })
    O(fx3.all, { note: async () => void (acct = 'a2'), slackIntentsForItem: intents })
    const setTimer = (fn: () => void) => (queueMicrotask(fn), { cancel: () => {} })
    const t3 = { setTimer, confirmTimers: new Map(), confirmGen: new Map() }
    const rt3 = makeRt(fx3.all, signal, () => 1_000, t3)
    const runC = async () => {
      scheduleConfirm({ rt: rt3, accountId: 'a1', epoch: 0 }, asStub(fx3.intent), 1, asStub({}), 0)
      await new Promise((r) => setImmediate(r))
    }
    await runC()
    acct = 'a1'
    fx3.all.sync = vi.fn(async () => ((st = 'terminal'), { ok: true, value: { status: 'posted' } }))
    await runC()
    const c3 = [evs('slack_question_card').length, acctSpy.mock.calls.length]
    eq([...c3, intents.mock.calls.length], [0, 8, 3])
  })
  it('gates cleanup before row reads, omits held-only runs, gates pass_failed on bot scope, and reports removals/failures', async () => {
    const tr = bc.createBotWorkspaceCleanupTracker()
    const run = (k: bc.BotCleanupKeptRow[], fail = false, scope = () => false) =>
      tr('hourly', undefined, [], [], fail, false, k, scope)
    const assertZero = (n: number) => {
      let r = 0
      const p = (k: string, v: string) => Object.defineProperty({}, k, { get: () => (++r, v) })
      const rems = Array.from({ length: n }, () => p('reason', 'bot-workspace'))
      const out = { outcome: 'kept', keepCause: 'bot-work-active' }
      const mk = (_: unknown, i: number) =>
        O(p('reason', 'bot-workspace'), { ref: p('worktreeId', `wt-${i}`), outcome: out })
      tr('hourly', undefined, asStub(rems), asStub(Array.from({ length: n }, mk)), false, false, [])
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
    const row = (id: string, outcome: { outcome: string; error?: string; keepCause?: string }) =>
      O({ ref: { worktreeId: id }, reason: 'bot-workspace' }, { outcome })
    // Held-only passes (from keptRows or recheck kept rows) emit nothing and consume no session budget.
    for (let i = 0; i < 6; i += 1) {
      run([k1, k2, nb])
    }
    tr(
      'hourly',
      undefined,
      [],
      [row('k3', { outcome: 'kept', keepCause: 'bot-work-active' })],
      false,
      false
    )
    const ce = () => evs('bot_workspace_cleanup_run')
    expect(ce()).toHaveLength(0)
    const tmp = mkdtempSync(join(tmpdir(), 'orca-cln-tel-'))
    try {
      await runCleanupFailPass(tmp, false, true, true)
      await runCleanupFailPass(tmp, true, false)
      expect(ce()).toHaveLength(0)
      await runCleanupFailPass(tmp, true, true, true)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
    eq(pick(ce()[0]!, 'result,candidates,failed,reason,keep_reason'), [
      'failed',
      0,
      0,
      'pass_failed',
      undefined
    ])
    const ab = bc.tagCleanupFailure({ outcome: 'failed', error: 'aborted' }, 'aborted')
    tr('hourly', undefined, [{ reason: 'bot-workspace' }], [row('ab', ab)], false, true)
    expect(ce()).toHaveLength(1)
    tr('hourly', undefined, [], [row('ok1', { outcome: 'removed' })], false, false, [k1, k2, nb])
    eq(pick(ce()[1]!, 'result,candidates,removed,kept,failed,keep_reason'), [
      'success',
      3,
      1,
      2,
      0,
      'multiple'
    ])
    const f0 = bc.tagCleanupFailure({ outcome: 'failed', error: 'rm' }, 'removal_failed')
    tr('hourly', undefined, [], [row('f0', f0)], false, false, [k1])
    eq(pick(ce()[2]!, 'result,candidates,failed,reason,keep_reason'), [
      'failed',
      2,
      1,
      'removal_failed',
      'bot_storage_unverified'
    ])
    const f1 = bc.tagCleanupFailure({ outcome: 'failed', error: 'recheck' }, 'recheck_failed')
    const f2 = bc.tagCleanupFailure({ outcome: 'failed', error: 'unconf' }, 'checkout_unconfirmed')
    eq(Object.keys(f1), ['outcome', 'error'])
    const ok202 = Array.from({ length: 202 }, (_, i) => row(`r-${i}`, { outcome: 'removed' }))
    const rems = Array.from({ length: 206 }, () => ({ reason: 'bot-workspace' }))
    const allR = [...ok202, row('f1', f1), row('f2', f2), row('ab2', ab)]
    tr('startup', undefined, rems, allR, true, false)
    const ks =
      'trigger,result,candidates,removed,failed,reason,recheck_failed_count,checkout_unconfirmed_count,pass_failed_count'
    eq(pick(ce()[3]!, ks), ['startup', 'partial', 205, 202, 3, 'multiple', 1, 1, 1])
    assertZero(1_000)
  })
  it('samples bot_item_restore_outcome shown at 5% while keeping all failures, and omits keep-only chat_history_cleanup_run', async () => {
    const store = await startTelemetry(true)
    const { ipcMain } = await import('electron')
    registerTelemetryHandlers(store, { registrar: ipcMain })
    const ipc = ipcHandlers.get('telemetry:track')!
    eq(
      ok(botItemRestoreOutcomeSchema, [
        { panel: 'bot', result: 'shown' },
        { panel: 'bot', result: 'shown', sample_rate: 0.05 },
        { panel: 'bot', result: 'shown', sample_rate: 0.1 },
        { panel: 'group', result: 'missing' },
        { panel: 'group', result: 'missing', sample_rate: 0.05 }
      ]),
      [1, 1, 0, 1, 0]
    )
    const nonShown = ['missing', 'forbidden', 'member_removed', 'offline', 'read_failed'] as const
    eq(
      telemetryEventSampleRate(
        'bot_item_restore_outcome',
        { panel: 'bot', result: 'shown' },
        0,
        () => undefined
      ),
      0.05
    )
    eq(
      nonShown.map((result) =>
        telemetryEventSampleRate(
          'bot_item_restore_outcome',
          { panel: 'bot', result },
          0,
          () => undefined
        )
      ),
      [1, 1, 1, 1, 1]
    )
    const rand = vi.spyOn(Math, 'random').mockReturnValue(0.5)
    expect(ipc({}, 'bot_item_restore_outcome', { panel: 'bot', result: 'shown' })).toBe(false)
    for (const result of nonShown) {
      expect(ipc({}, 'bot_item_restore_outcome', { panel: 'group', result })).toBe(true)
    }
    rand.mockReturnValue(0.01)
    expect(ipc({}, 'bot_item_restore_outcome', { panel: 'bot', result: 'shown' })).toBe(true)
    const restores = evs('bot_item_restore_outcome')
    eq(
      restores.map((e) => [e.result, e.sample_rate]),
      [...nonShown.map((r) => [r, undefined]), ['shown', 0.05]]
    )
    expect(
      botItemRestoreOutcomeSchema.safeParse({
        panel: restores.at(-1)?.panel,
        result: restores.at(-1)?.result,
        sample_rate: restores.at(-1)?.sample_rate
      }).success
    ).toBe(true)

    const zero = { deleted: 0, bytes: 0, kept: 0, failed: 0 }
    const mkTel = (
      agents: Partial<ChatHistoryCleanupTelemetry['agents']> = {},
      outcome: ChatHistoryCleanupTelemetry['outcome'] = 'completed'
    ): ChatHistoryCleanupTelemetry => ({
      outcome,
      nestedParents: 2,
      outOfScope: 0,
      agents: { orcaChats: zero, claude: zero, codex: zero, otherAgents: zero, ...agents },
      topKeptReason: 'still_exists'
    })
    const base = {
      trigger: 'hourly' as const,
      orcaChatsOn: true,
      transcriptsOn: true,
      elapsedMs: 50
    }
    // Routine clean completed runs (with or without deletions) and skipped_no_nested_parents are omitted.
    reportChatHistoryCleanupRun({
      ...base,
      outcome: 'completed',
      telemetry: mkTel({ claude: { deleted: 0, bytes: 0, kept: 12, failed: 0 } })
    })
    reportChatHistoryCleanupRun({
      ...base,
      outcome: 'completed',
      telemetry: mkTel({ codex: { deleted: 1, bytes: 1024, kept: 3, failed: 0 } })
    })
    reportChatHistoryCleanupRun({ ...base, outcome: 'completed', telemetry: mkTel() })
    reportChatHistoryCleanupRun({ ...base, outcome: 'completed' })
    reportChatHistoryCleanupRun({ ...base, outcome: 'skipped_no_nested_parents' })
    expect(evs('chat_history_cleanup_run')).toHaveLength(0)
    // Partial failures, per-agent failures, and non-completed outcomes are all preserved at 100%.
    reportChatHistoryCleanupRun({
      ...base,
      outcome: 'completed',
      telemetry: mkTel({
        codex: { deleted: 1, bytes: 1024, kept: 3, failed: 0 },
        orcaChats: { deleted: 0, bytes: 0, kept: 1, failed: 1 }
      })
    })
    reportChatHistoryCleanupRun({ ...base, outcome: 'failed' })
    reportChatHistoryCleanupRun({ ...base, outcome: 'timed_out' })
    reportChatHistoryCleanupRun({
      ...base,
      outcome: 'skipped_catalog_incomplete',
      telemetry: mkTel({}, 'skipped_catalog_incomplete')
    })
    reportChatHistoryCleanupRun({
      ...base,
      outcome: 'budget_resumed',
      telemetry: mkTel({ claude: { deleted: 0, bytes: 0, kept: 5, failed: 0 } }, 'budget_resumed')
    })
    eq(
      evs('chat_history_cleanup_run').map((e) => [
        e.outcome,
        e.codex_deleted_bucket,
        e.orca_chats_failed_bucket
      ]),
      [
        ['completed', '1_10', '1_10'],
        ['failed', '0', '0'],
        ['timed_out', '0', '0'],
        ['skipped_catalog_incomplete', '0', '0'],
        ['budget_resumed', '0', '0']
      ]
    )
  })
  it('bounds/clears Slack staging with zero extra account lookups, reports 401 once, and dedupes retries/answers', async () => {
    const { signal } = new AbortController()
    const [acctOff, fxOff] = [vi.fn(A1), makeSlackFx(401, 'u401-off')]
    fxOff.all.accountId = acctOff
    await startTelemetry(false)
    await drain(makeRt(fxOff.all, signal), fxOff.all, signal)
    await shutdownTelemetry()
    await startTelemetry(true)
    const [p1, p2] = [bo.createSlackQuestionCardPostPass(), bo.createSlackQuestionCardPostPass()]
    p1.notePosted('stage-1')
    p2.notePosted('stage-1')
    eq([p1.flush(false), p2.flush(true)], [false, true])
    const cap = bo.createSlackQuestionCardPostPass()
    Array.from({ length: 505 }, (_, i) => cap.notePosted(`c-${i}`))
    eq([cap.notePosted('c-504'), cap.notePosted('c-0'), cap.flush(false)], [505, 506, false])
    const rFail = () => bo.reportSlackQuestionCardAnswerFailed('bot_paused', 'del-r')
    captureThrow = true
    const fThrow = rFail()
    captureThrow = false
    eq([fThrow, rFail(), rFail()], [false, true, false])
    const [fx401, acctOn] = [makeSlackFx(401, 'u401'), vi.fn(A1)]
    fx401.all.accountId = acctOn
    const rt401 = makeRt(fx401.all, signal)
    await drain(rt401, fx401.all, signal)
    expect(acctOn.mock.calls.length).toBe(acctOff.mock.calls.length)
    await Promise.all([drain(rt401, fx401.all, signal), drain(rt401, fx401.all, signal)])
    const u401 = () =>
      evs('slack_question_card')
        .filter((e) => e.reason === 'unauthorized')
        .map((e) => e.failed_count)
    eq([fx401.sync.mock.calls.length, u401()], [3, [1]])
    const fxP2 = makeSlackFx(401, 'u-p2')
    const p1Rows = Array.from({ length: 100 }, (_, i) => ({ ...fxP2.intent, itemUid: `p-${i}` }))
    let [pg, stale] = [0, false]
    fxP2.all.slackIntentsDirtyPage = async () => (pg++ ? rej('p2')() : p1Rows)
    await expect(drain(makeRt(fxP2.all, signal), fxP2.all, signal)).rejects.toThrow('p2')
    eq(u401(), [1, 100])
    fxP2.all.slackIntentsDirtyPage = async () => [p1Rows[0]!]
    await drain(makeRt(fxP2.all, signal), fxP2.all, signal)
    eq(u401(), [1, 100])
    const qRows = Array.from({ length: 100 }, (_, i) => ({ ...fxP2.intent, itemUid: `q-${i}` }))
    pg = 0
    fxP2.all.slackIntentsDirtyPage = async () => (pg++ ? ((stale = true), rej('p2')()) : qRows)
    const rtStale = makeRt(fxP2.all, signal, () => 1_000, { stale: () => stale })
    await expect(drain(rtStale, fxP2.all, signal)).rejects.toThrow('p2')
    eq(u401(), [1, 100])
    fxP2.all.slackIntentsDirtyPage = async () => [qRows[0]!]
    await drain(makeRt(fxP2.all, signal), fxP2.all, signal)
    eq(u401(), [1, 100, 1])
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
    const slRes = [
      fx.sync.mock.calls.length,
      cnt('reason', 'service_error'),
      cnt('result', 'answered')
    ]
    eq(slRes, [3, 1, 1])
  })
  it('tracks only owner Home Chat composer switches with zero refusal journal reads and connector commit-error exclusion', async () => {
    await startTelemetry(true)
    const bCfg = { id: 'bot-1', agent: 'claude' as const, folderWorkspaceId: 'home-bot-1' }
    const bot = makeTestBot({ ...bCfg, chatSessionId: 'owner-home', chatAgent: 'claude' })
    const wsId = folderWorkspaceKey(bot.folderWorkspaceId)
    let homeThrows = false
    const setHome = () => (homeThrows ? rej('home boom')() : Promise.resolve(bot))
    const botOfRecord = (r: { location: { workspaceId: string } }) =>
      r.location.workspaceId === wsId ? bot : null
    const onSw = createBotProviderSwitchSync({ botOfRecord, bots: { setHome } })
    type CArgs = Parameters<typeof commitProviderSwitchOnRecord>
    const [loc, U] = [{ workspaceId: wsId }, () => undefined]
    const makeCtx = (o: { upd?: boolean; post?: boolean; sub?: Record<string, unknown> }) => {
      const okR = (sessionId: string, provider: string) =>
        O({ sessionId, provider, location: loc }, { lease: { runtimeFence: 2 }, options: {} })
      const upd = (sid: string, m: { commit?: { provider: string } }) =>
        o.upd ? rej('upd boom')() : Promise.resolve(okR(sid, m.commit?.provider ?? 'codex'))
      const itemBody = vi.fn(async () => o.sub)
      const cc = async () => ({ hasConversationHistory: false })
      const pauses = async () => (o.post ? [{ reason: 'failed', usageLimit: true }] : [])
      const write = () => (o.post ? rej('post boom')() : Promise.resolve({ value: 1 }))
      const reads = { itemBody, continuationContext: cc }
      const journal = O({ reads, queuedMessages: { pauses } }, { resolveDispatch: NOOP, write })
      const store = { getRecord: U, getConversation: U, updateRecord: upd }
      const deps = { store, onProviderSwitched: onSw, agents: [] }
      const c0 = { deps, now: () => 1_000, publish: NOOP, publishWorkChanged: NOOP }
      const s0 = { journal, params: { envelope: { clientOperationId: 'op' } } }
      return { itemBody, ctx: asStub<CArgs[0]>(c0), session: asStub<CArgs[2]>(s0) }
    }
    const rec = (sid: string, st?: Record<string, unknown>) => {
      const b = { sessionId: sid, provider: 'claude', location: loc, lease: { runtimeFence: 1 } }
      return asStub<CArgs[3]>(st ? { ...b, stagedTargetSelection: st } : b)
    }
    const s0 = { kind: 'message', origin: 'connector' }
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
    const ref = (
      c: ReturnType<typeof makeCtx>,
      sid: string,
      r: {
        cause: 'noAccount' | 'approvals'
        origin: 'client' | 'host'
        st?: Record<string, unknown>
      }
    ) => {
      const s = O(
        { clientMessageId: 'm1', queuedMessageId: 'q1' },
        { origin: r.origin, targetSelection: { agent: 'codex' } }
      )
      return failSwitch(c.ctx, sid, c.session, rec(sid, r.st), asStub(s), 'codex', r.cause)
    }
    const cConn = makeCtx({ sub: s0 })
    const cHome = makeCtx({ sub: { kind: 'message', typedBy: { by: 'device', phone: 'p1' } } })
    const cSide = makeCtx({ sub: { kind: 'message', typedBy: { by: 'host' } } })
    await commit(cConn, 'slack-thread-1')
    cConn.itemBody.mockClear()
    await commit(cHome, 'owner-home', { source: 'default-follow' })
    await ref(cConn, 'owner-home', { cause: 'noAccount', origin: 'host' })
    await commit(cSide, 'side-chat')
    await ref(cSide, 'side-chat', { cause: 'approvals', origin: 'client' })
    await expect(commit(makeCtx({ upd: true, sub: s0 }), 'owner-home')).rejects.toThrow('upd boom')
    await expect(commit(makeCtx({ post: true }), 'owner-home')).rejects.toThrow('post boom')
    eq([evs('bot_agent_switch').length, cConn.itemBody.mock.calls.length], [0, 0])
    const up = commit(makeCtx({ upd: true }), 'owner-home', { changedBy: { via: 'composer' } })
    await expect(up).rejects.toThrow('upd boom')
    await commit(cHome, 'owner-home')
    homeThrows = true
    await commit(cHome, 'owner-home', { typedBy: { by: 'host' } })
    homeThrows = false
    const cRef = makeCtx({ sub: { kind: 'message', typedBy: { by: 'device', phone: 'p1' } } })
    const st = { agent: 'codex', changedBy: { via: 'composer', by: { kind: 'device' } } }
    await ref(cRef, 'owner-home', { cause: 'approvals', origin: 'client', st })
    expect(cRef.itemBody.mock.calls.length).toBe(0)
    const swRows = () => evs('bot_agent_switch').map((e) => pick(e, 'surface,origin,result,reason'))
    eq(swRows(), [
      ['composer', 'desktop', 'failed', 'provider_commit_failed'],
      ['composer', 'mobile', 'success', undefined],
      ['composer', 'desktop', 'failed', 'home_sync_failed'],
      ['composer', 'paired', 'failed', 'approvals']
    ])
    resetEventSamplingForSession()
    captured.length = 0
    const sw = bo.createBotUpdateSwitchTracker('settings', false, { caller: { kind: 'desktop' } })
    sw.onStage({ kind: 'requested' })
    expect(() => sw.onFail(new InvalidArgumentError('bad'))).toThrow('bad')
    expect(() => sw.onFail(new Error('io'))).toThrow('io')
    ;(['superseded', 'synced', 'host_unavailable'] as const).forEach((s) => sw.onSynced(s))
    eq(swRows(), [
      ['settings', 'desktop', 'failed', 'invalid_setup'],
      ['settings', 'desktop', 'failed', 'save_failed'],
      ['settings', 'desktop', 'success', undefined],
      ['settings', 'desktop', 'failed', 'host_unavailable']
    ])
  })
})
