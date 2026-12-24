import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import * as S from '../../shared/telemetry/schemas/telemetry-bot-outcome-schemas'
import type { Store } from '../persistence/loading-store/store'
import type * as del from '../workspaces/cleanup/workspace-cleanup-checked-deletion'
import { appOpenedSettingProps } from './app-opened-setting-props'
import * as bo from './bot-outcomes'
import { initTelemetry, shutdownTelemetry } from './client'
import { resetEventSamplingForSession } from './event-sampling'
import { registerTelemetryHandlers } from '../ipc/telemetry'
import * as adm from '../bots/bot-item-answer-admission'
import { drainDirtyPages } from '../bots/bot-item-slack-drain-step'
import type { DrainRuntime } from '../bots/bot-item-slack-drain-confirm'
import type { BotItemsRemote } from '../bots/bot-items-ops'

vi.hoisted(() =>
  Object.assign(globalThis, { ORCA_BUILD_IDENTITY: 'stable', ORCA_POSTHOG_WRITE_KEY: 'phc_test' })
)

const captured: { event: string; properties: Record<string, unknown> }[] = []
const ipcHandlers = new Map<string, (...a: unknown[]) => unknown>()

vi.mock('posthog-node', () => ({
  PostHog: class {
    optOut = async () => {}
    optIn = async () => {}
    capture = (m: { event: string; properties: Record<string, unknown> }) => void captured.push(m)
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
  getAppEnvironment: () => ({ getVersion: () => '1.5.0' }),
  hasAppEnvironment: () => true
}))
vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: vi.fn() }) }))

const asStub = <T>(v: unknown): T =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub.
  v as T

const makeStore = (optedIn: boolean, extra: Partial<GlobalSettings> = {}) => {
  const telemetry = {
    optedIn,
    installId: '11111111-1111-4111-8111-111111111111',
    existedBeforeTelemetryRelease: false
  }
  let s: GlobalSettings = { ...getDefaultSettings('/home'), ...extra, telemetry }
  return asStub<Store>({
    getActivityBarPosition: () => 'side',
    getSettings: () => s,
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

const pick = (o: Record<string, unknown>, keys: string) => keys.split(',').map((k) => o[k])
const evs = (n: string) => captured.filter((m) => m.event === n).map((m) => m.properties)
const ok = (s: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) =>
  s.safeParse(v).success
const SW = { surface: 'settings' as const, origin: 'desktop' as const, result: 'success' as const }
const CLN_Z = { trigger: 'hourly', candidates: 1, removed: 0, archived: 0, kept: 1, failed: 0 }
const EXT = 'T1:C1:1700.1:UBOT1'

beforeEach(() => {
  captured.length = 0
  ipcHandlers.clear()
  ;['DO_NOT_TRACK', 'ORCA_TELEMETRY_DISABLED', 'CI', 'GITHUB_ACTIONS'].forEach((k) =>
    vi.stubEnv(k, '')
  )
  resetEventSamplingForSession()
})

afterEach(async () => (await shutdownTelemetry(), vi.unstubAllEnvs(), vi.restoreAllMocks()))

describe('bot outcome telemetry invariants', () => {
  it('enforces strict schemas, rejects PII/extra fields, and validates sparse counts', () => {
    const mc = {
      ...CLN_Z,
      result: 'partial',
      candidates: 3,
      removed: 1,
      kept: 0,
      failed: 2,
      reason: 'multiple',
      recheck_failed_count: 1,
      removal_failed_count: 1
    }
    const p = { operation: 'post', result: 'posted', posted_count: 1, failed_count: 0 }
    const mp = { ...p, result: 'failed', posted_count: 0, failed_count: 2, reason: 'multiple' }
    const ans = { operation: 'answer', result: 'failed', reason: 'stale_question' }
    expect([
      ok(S.botAgentSwitchSchema, SW),
      ok(S.botAgentSwitchSchema, { ...SW, reason: 'save_failed' }),
      ok(S.botAgentSwitchSchema, { ...SW, result: 'failed' }),
      ok(S.botAgentSwitchSchema, { ...SW, botId: 'secret' }),
      ok(S.slackQuestionCardSchema, p),
      ok(S.slackQuestionCardSchema, { ...mp, network_count: 1, rate_limited_count: 1 }),
      ok(S.slackQuestionCardSchema, { ...mp, network_count: 1 }),
      ok(S.slackQuestionCardSchema, { ...ans, result: 'answered' }),
      ok(S.slackQuestionCardSchema, { ...ans, deliveryId: 'x' }),
      ok(S.botWorkspaceCleanupRunSchema, mc),
      ok(S.botWorkspaceCleanupRunSchema, { ...mc, path: '/tmp/wt' }),
      ok(S.botWorkspaceCleanupRunSchema, { ...mc, candidates: 0 })
    ]).toEqual([true, false, false, false, true, true, false, false, false, true, false, false])
  })

  it('blocks renderer IPC spoofing, enforces opt-out, stamps app_opened, and caps per session', async () => {
    const store = await startTelemetry(true)
    registerTelemetryHandlers(store)
    const ipc = ipcHandlers.get('telemetry:track')!
    expect([
      ipc({}, 'bot_agent_switch', SW),
      ipc({}, 'slack_question_card', { operation: 'answer', result: 'answered' }),
      ipc({}, 'bot_workspace_cleanup_run', { ...CLN_Z, result: 'held' }),
      captured.length
    ]).toEqual([false, false, false, 0])

    const pol = getDefaultSettings('/home').workspaceCleanupPolicy!
    const customPatch = {
      experimentalSlackQuestionCards: true,
      workspaceCleanupPolicy: { ...pol, botWorkspaces: { enabled: false } }
    }
    const flags = (extra?: Partial<GlobalSettings>) =>
      pick(
        { ...appOpenedSettingProps(makeStore(true, extra).getSettings()) },
        'slack_question_cards_enabled,bot_workspace_cleanup_enabled'
      )
    expect([flags(), flags(customPatch)]).toEqual([
      [false, true],
      [true, false]
    ])
    Array.from({ length: 6 }, () => bo.reportBotAgentSwitch(SW))
    Array.from({ length: 10 }, () => bo.reportSlackQuestionCardAnswered())
    expect([evs('bot_agent_switch').length, evs('slack_question_card').length]).toEqual([4, 8])
    resetEventSamplingForSession()
    expect([bo.reportBotAgentSwitch(SW), evs('bot_agent_switch').length]).toEqual([true, 5])
    await shutdownTelemetry()
    await startTelemetry(false)
    const offOk = bo.reportBotAgentSwitch(SW)
    await shutdownTelemetry()
    vi.stubEnv('DO_NOT_TRACK', '1')
    await startTelemetry(true)
    expect([offOk, bo.reportBotAgentSwitch(SW)]).toEqual([false, false])
  })

  it('tracks bot workspace cleanup: 0-candidate silent, kept-only dedupe, >200 uncapped, WeakMap stages', async () => {
    await startTelemetry(true)
    const trackCln = bo.createBotWorkspaceCleanupTracker()
    const bw = [{ reason: 'bot-workspace' }]
    const kept = {
      ref: { executionHostId: 'local', worktreeId: 'wt-1' },
      reason: 'bot-workspace',
      outcome: { outcome: 'kept', keepCause: 'bot-work-active', keptOnRecheck: true }
    }
    trackCln('run-now', undefined, bw, [kept], false, false)
    trackCln('hourly', { ids: new Set(['wt-1']) }, bw, [kept], false, false)
    trackCln('hourly', undefined, [{ reason: 'merged' }], [], false, false)
    expect(evs('bot_workspace_cleanup_run')).toHaveLength(0)

    for (const rem of [bw, bw, [], bw]) {
      trackCln('hourly', undefined, rem, rem.length ? [kept] : [], false, false)
    }
    expect(evs('bot_workspace_cleanup_run')).toHaveLength(2)

    const mkFail = (s: 'recheck_failed' | 'checkout_unconfirmed') =>
      bo.tagCleanupFailure({ outcome: 'failed', error: s }, s)
    const [f1, f2] = [mkFail('recheck_failed'), mkFail('checkout_unconfirmed')]
    expect(Object.keys(f1)).toEqual(['outcome', 'error'])
    const row = (id: string, outcome: del.RemovalOutcome | { outcome: string }) => ({
      ref: { worktreeId: id },
      reason: 'bot-workspace',
      outcome
    })
    const results = [
      ...Array.from({ length: 202 }, (_, i) => row(`r-${i}`, { outcome: 'removed' })),
      row('f1', f1),
      row('f2', f2)
    ]
    trackCln(
      'startup',
      undefined,
      Array.from({ length: 205 }, () => bw[0]!),
      results,
      true,
      false
    )
    const keys =
      'trigger,result,candidates,removed,failed,reason,recheck_failed_count,checkout_unconfirmed_count,pass_failed_count'
    expect(pick(evs('bot_workspace_cleanup_run')[2]!, keys)).toEqual([
      'startup',
      'partial',
      205,
      202,
      3,
      'multiple',
      1,
      1,
      1
    ])
  })

  it('suppresses Slack post retries, duplicate/replay answers, refusals, and non-agent bot switches', async () => {
    await startTelemetry(true)
    const pass = bo.createSlackQuestionCardPostPass()
    pass.notePosted('i1:1:1')
    pass.notePosted('i1:1:1')
    pass.failIf(true, 'i2:1:1', 'rate_limited')
    pass.flush()
    bo.reportSlackQuestionCardConfirm('i3:1:1', 'queued_unconfirmed', 'confirmation_timeout')
    bo.reportSlackQuestionCardConfirm('i3:1:1', 'posted')
    expect(evs('slack_question_card')).toHaveLength(2)

    const id = { accountId: 'a1', hostId: 'h1', botId: 'b1', rootChatId: 'c1' }
    const origin = { ...id, source: 'slack' as const, externalId: EXT }
    const item = {
      uid: 'u1',
      number: 1,
      ownerBotId: 'b1',
      chatId: 'c1',
      assigneeKind: null,
      status: 'needs_you',
      title: 'Ask?',
      questionEvent: 1
    }
    const ev = {
      id: 1,
      kind: 'commented',
      actor: { kind: 'bot', botId: 'b1', chatId: 'c1' },
      data: { text: 'Go?' }
    }
    const link = {
      source: 'slack' as const,
      externalId: EXT,
      bot: { kind: 'bot' as const, botId: 'b1' },
      muted: false
    }
    let now = 1_000
    const reqs: (number | null)[] = [99, null, null]
    const outs = [
      { uid: 'u1', eventId: 2, unchanged: true },
      { uid: 'u1', eventId: 3 }
    ]
    const sync = vi.fn(async () => ({ ok: false, status: 503, error: 'down', retryAfterMs: null }))
    const noop = vi.fn(async () => {})
    const all = {
      enabled: () => true,
      accountId: () => 'a1',
      hostId: () => 'h1',
      bot: () => ({ id: 'b1', paused: false }),
      linkOfChat: async () => link,
      slackIntentsDirtyPage: async () => [
        {
          ...origin,
          itemUid: 'u1',
          cycle: 1,
          revision: 1,
          ackedRevision: 0,
          state: 'open' as const,
          desiredEvent: 1
        }
      ],
      get: async () => item,
      events: async () => [ev],
      itemSlackOrigin: async () => origin,
      ownerCommentByRequest: async () => reqs.shift() ?? null,
      ownerComment: async () => outs.shift()!,
      sync,
      note: noop,
      changed: noop,
      sendOwedMail: noop,
      retryDelaysMs: [10, 10]
    }
    const { signal } = new AbortController()
    const rt = asStub<DrainRuntime>({
      deps: all,
      now: () => now,
      warn: noop,
      stale: () => false,
      signal: () => signal,
      retries: new Map(),
      receipts: new Map(),
      noted: new Set(),
      deferred: new Set()
    })
    for (const dt of [100, 100, 100]) {
      now += dt
      await drainDirtyPages(
        { rt, store: asStub<BotItemsRemote>(all), accountId: 'a1', epoch: 0, signal },
        'h1',
        new Set()
      )
    }
    const conv = { source: 'slack' as const, externalId: EXT }
    const base = {
      kind: 'item_answer' as const,
      expiresAt: 9_999,
      conversation: conv,
      originConversation: conv,
      botId: 'b1',
      itemUid: 'u1',
      cycle: 1,
      revision: 1,
      askEventId: 1,
      interactionId: 'ix-1',
      actor: { userId: 'U1', role: 'owner' as const },
      answer: { mode: 'prose' as const, text: 'yes' }
    }
    for (const deliveryId of ['d-dup', 'd-replay', 'd-fresh']) {
      await adm.handleBotItemAnswerDelivery(asStub<adm.BotItemAnswerDeps>(all), {
        ...base,
        deliveryId
      })
    }
    bo.reportSlackQuestionCardAnswerFailed('bot_paused', 'ref-1')
    bo.reportSlackQuestionCardAnswerFailed('bot_paused', 'ref-1')
    const sl = evs('slack_question_card')
    const cnt = (k: string, v: string) => sl.filter((e) => e[k] === v).length
    expect([
      sync.mock.calls.length,
      cnt('reason', 'service_error'),
      cnt('result', 'answered'),
      cnt('reason', 'bot_paused')
    ]).toEqual([3, 1, 1, 1])

    const sw = bo.createBotUpdateSwitchTracker('settings', false, { caller: { kind: 'desktop' } })
    ;(['superseded', 'synced', 'host_unavailable'] as const).forEach((s) => sw.onSynced(s))
    const isHome = (x: string) => x === 'bot-home'
    const rec = { provider: 'claude', location: { workspaceId: 'bot-home' } }
    const mob = { provider: 'codex', typedBy: { by: 'device', phone: 'p1' } }
    bo.reportBotComposerSwitchCommit(isHome, rec, { provider: 'claude' })
    bo.reportBotComposerSwitchCommit(isHome, rec, { provider: 'codex', source: 'default-follow' })
    bo.reportBotComposerSwitchCommit(isHome, { ...rec, location: { workspaceId: 'x' } }, mob)
    bo.reportBotComposerSwitchCommit(isHome, rec, mob)
    bo.reportBotComposerSwitchRefusal(isHome, rec, { via: 'cli' }, 'approvals')
    expect(evs('bot_agent_switch').map((e) => pick(e, 'surface,origin,result,reason'))).toEqual([
      ['settings', 'desktop', 'success', undefined],
      ['settings', 'desktop', 'failed', 'host_unavailable'],
      ['composer', 'mobile', 'success', undefined],
      ['composer', 'cli', 'failed', 'approvals']
    ])
  })
})
