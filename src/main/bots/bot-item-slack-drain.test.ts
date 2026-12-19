import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CONNECTOR_ITEM_ASK_CARD_FEATURE } from '../../shared/connector-cloud-features'
import type {
  ConnectorItemAskSyncRequest,
  ConnectorItemAskSyncResponse
} from '../../shared/connector-item-ask-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ConnectorResult } from '../connector-cloud/connector-cloud-request'
import { sanitizeSlackItemAskPayload } from '../connector-cloud/connector-slack-text'
import { GoneChats } from '../external-conversations/external-conversation-gone-chats'
import { BOT_ITEM_QUESTION_ORIGIN_CARD_ENABLED } from './bot-item-question-origin-card'
import { BotItemSlackDrain, type BotItemSlackDrainDeps } from './bot-item-slack-drain'
import type { BotItemSlackOrigin } from './bot-item-slack-origin'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import type { BotItemsRemote } from './bot-items-ops'
import { BotItemsStore } from './bot-items-store'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-root-1' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const THREAD_ID = 'T1:C1:1700.1:UBOT1'
const THREAD_URL = 'https://app.slack.com/client/T1/C1/thread/C1-1700.1'
const ORIGIN: BotItemSlackOrigin = {
  accountId: 'acct-1',
  hostId: 'host-1',
  botId: BOT.botId,
  rootChatId: BOT.chatId,
  source: 'slack',
  externalId: THREAD_ID
}
const LIVE_LINK: Pick<ExternalConversationLink, 'source' | 'externalId' | 'bot' | 'muted'> = {
  source: 'slack',
  externalId: THREAD_ID,
  bot: { kind: 'bot', botId: BOT.botId }
}

const remoteOf = (store: BotItemsStore): BotItemsRemote =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Proxy delegates every BotItemsRemote method directly to the real BotItemsStore instance in tests.
  new Proxy(
    {},
    {
      get: (_t, prop: string | symbol) =>
        prop === 'then'
          ? undefined
          : async (...a: unknown[]) => {
              const fn = Reflect.get(store, prop)
              return typeof fn === 'function' ? fn.apply(store, a) : undefined
            }
    }
  ) as BotItemsRemote

async function flush(n = 25): Promise<void> {
  for (let i = 0; i < n; i++) {
    await Promise.resolve()
  }
}

function createClock(t = 10_000) {
  const timers: { runAt: number; fn: () => void; canceled: boolean }[] = []
  return {
    now: () => t,
    setTimer: (fn: () => void, ms: number) => {
      const e = { runAt: t + ms, fn, canceled: false }
      timers.push(e)
      return { cancel: () => void (e.canceled = true) }
    },
    active: () => timers.filter((x) => !x.canceled).length,
    advance: async (ms: number) => {
      t += ms
      for (const e of timers.filter((x) => !x.canceled && x.runAt <= t)) {
        e.canceled = true
        e.fn()
      }
      await flush()
    }
  }
}

describe('durable Slack item-ask drain and path sanitization', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

  const openDb = (options?: { slackIntentsEnabled?: boolean }) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-slack-drain-'))
    dirs.push(dir)
    const path = join(dir, 'bot-items.sqlite')
    return { path, store: BotItemsStore.open(path, options) }
  }
  const addItem = (
    store: BotItemsStore,
    title = 'Ship PR 8',
    slackOrigin: BotItemSlackOrigin = ORIGIN,
    at = 1000
  ) =>
    store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'thread', title: '#eng' },
        title,
        status: 'working',
        links: [],
        startedIn: THREAD_URL,
        slackOrigin
      },
      BOT,
      at
    ).uid
  const ok = (
    r: Pick<ConnectorItemAskSyncRequest, 'cycle' | 'revision'>,
    status: ConnectorItemAskSyncResponse['status'],
    receiptId?: string,
    error?: string
  ): ConnectorResult<ConnectorItemAskSyncResponse> => ({
    ok: true,
    value: {
      status,
      cycle: r.cycle,
      revision: r.revision,
      ...(receiptId ? { receiptId } : {}),
      ...(error ? { error } : {})
    }
  })

  const makeDrain = (
    store: () => BotItemsStore | null,
    overrides: Partial<BotItemSlackDrainDeps> = {}
  ) => {
    const clock = createClock()
    const requests: ConnectorItemAskSyncRequest[] = []
    const notes: { botId: string; chatId: string; noteId: string; text: string }[] = []
    const drain = new BotItemSlackDrain({
      enabled: () => true,
      existingStore: async () => (store() ? remoteOf(store()!) : null),
      accountId: () => 'acct-1',
      hostId: () => 'host-1',
      cloudFeatures: () => new Set([CONNECTOR_ITEM_ASK_CARD_FEATURE]),
      bot: (id) =>
        id === BOT.botId
          ? { id, paused: false, notifications: { needsPermission: true } }
          : undefined,
      linkOfChat: async () => LIVE_LINK,
      sync: async (req) => (
        requests.push(req),
        ok(req, req.state === 'terminal' ? 'retired' : 'posted', `rcpt-${req.itemUid}-${req.cycle}`)
      ),
      note: async (botId, chatId, noteId, text) => void notes.push({ botId, chatId, noteId, text }),
      now: clock.now,
      setTimer: clock.setTimer,
      retryDelaysMs: [100, 200, 400],
      confirmDelaysMs: [50, 100],
      warn: () => {},
      ...overrides
    })
    return { drain, clock, requests, notes }
  }

  it('defaults cards off and redacts local paths across every modal field', () => {
    expect(BOT_ITEM_QUESTION_ORIGIN_CARD_ENABLED).toBe(false)
    const q = {
      prompt: 'Edit /Users/alice/repo/config/prod.yaml?',
      recommended: 0,
      options: [
        {
          label: 'Use /Users/alice/repo/config/prod.yaml',
          detail: 'Writes /Users/alice/repo/dist/out.json'
        },
        {
          label: 'Keep /Users/alice/repo/config/staging.yaml',
          detail: 'Leaves /Users/alice/repo/dist/old.json intact'
        }
      ]
    }
    const structured = sanitizeSlackItemAskPayload({
      title: 'Fix /Users/alice/repo/src/server.ts crash',
      questionData: {
        images: [{ path: '/Users/alice/img.png', name: 'img.png', bytes: 10 }],
        skills: ['secret-skill'],
        transcript: '/Users/alice/private/transcript.jsonl',
        ask: { context: 'Private supplemental context in /Users/alice/notes.md', questions: [q] }
      }
    })
    expect(structured).toMatchObject({
      ok: true,
      title: 'Fix server.ts crash',
      content: {
        mode: 'structured',
        questions: [
          {
            prompt: 'Edit prod.yaml?',
            headLength: q.prompt.length,
            recommended: 0,
            options: [
              {
                label: 'Use prod.yaml',
                detail: 'Writes out.json',
                rawLabelLength: q.options[0]!.label.length
              },
              {
                label: 'Keep staging.yaml',
                detail: 'Leaves old.json intact',
                rawLabelLength: q.options[1]!.label.length
              }
            ]
          }
        ]
      }
    })
    expect(JSON.stringify(structured)).not.toMatch(/supplemental|alice|secret-skill/)
    expect(
      sanitizeSlackItemAskPayload({
        title: 'Review /home/bob/app/index.ts',
        questionData: {
          text: '[Image #1]\nCheck /home/bob/app/schema.sql',
          images: [{ path: '/home/bob/shot.png', name: 'shot.png', bytes: 123 }]
        }
      })
    ).toEqual({
      ok: true,
      title: 'Review index.ts',
      content: { mode: 'prose', text: 'Check schema.sql' }
    })
    const dupOpts = [{ label: '/Users/alice/a/c.json' }, { label: '/Users/alice/b/c.json' }]
    expect(
      sanitizeSlackItemAskPayload({
        title: 'Pick',
        questionData: { ask: { questions: [{ prompt: 'Which?', options: dupOpts }] } }
      })
    ).toEqual({ ok: false, reason: 'indistinguishable_options' })
  })

  it('recovers after crash post-commit, survives lost HTTP responses, and converges with CAS ack', async () => {
    const { path, store } = openDb({ slackIntentsEnabled: true })
    const uid = addItem(store, 'Crash recovery')
    store.set(uid, { status: 'needs_you', comment: 'Deploy to staging?' }, BOT, 2000)
    store.dispose()
    const reopened = BotItemsStore.open(path, { slackIntentsEnabled: true })
    let attempts = 0
    const { drain, clock, requests } = makeDrain(() => reopened, {
      sync: async (req) => (
        requests.push(req),
        ++attempts === 1
          ? { ok: false, status: null, error: null, retryAfterMs: null }
          : ok(req, 'posted', 'rcpt-1')
      )
    })
    await drain.startRecovery()
    await flush()
    expect([attempts, reopened.slackIntentsDirty().length, clock.active()]).toEqual([1, 1, 1])
    await clock.advance(100)
    expect([attempts, reopened.slackIntentsDirty().length, clock.active()]).toEqual([2, 0, 0])
    expect(drain.receiptOf(uid, requests[0]!.cycle)).toBe('rcpt-1')
    ;[drain, reopened].forEach((x) => x.dispose())
  })

  it('enforces prior-cycle retirement barrier and replays queued terminal sync before opening next cycle', async () => {
    const { store } = openDb({ slackIntentsEnabled: true })
    const uid = addItem(store, 'Two cycles')
    store.set(uid, { status: 'needs_you', comment: 'First?' }, BOT, 2000)
    const c1 = store.get(uid)!.questionEvent!
    store.ackSlackIntent(uid, c1, 1)
    store.ownerComment(uid, 'Yes', OWNER, [], 2100)
    store.set(uid, { status: 'needs_you', comment: 'Second?' }, BOT, 2200)
    const c2 = store.get(uid)!.questionEvent!
    let termCalls = 0
    const { drain, clock, requests } = makeDrain(() => store, {
      sync: async (req) => (
        requests.push(req),
        req.state === 'terminal'
          ? ok(req, ++termCalls === 1 ? 'queued' : 'retired')
          : ok(req, 'posted', 'rcpt-2')
      )
    })
    drain.nudge()
    await flush()
    expect(requests.map((r) => [r.cycle, r.state])).toEqual([[c1, 'terminal']])
    await clock.advance(100)
    expect(requests.map((r) => [r.cycle, r.state])).toEqual([
      [c1, 'terminal'],
      [c1, 'terminal'],
      [c2, 'open']
    ])
    expect([
      store.slackIntentsDirty().length,
      drain.receiptOf(uid, c1),
      drain.receiptOf(uid, c2)
    ]).toEqual([0, undefined, 'rcpt-2'])
    ;[drain, store].forEach((x) => x.dispose())
  })

  it('reads back queued open sync on bounded confirmation retry and fails privately on redaction collisions', async () => {
    const { store } = openDb({ slackIntentsEnabled: true })
    const uid = addItem(store, 'Async failure')
    store.set(uid, { status: 'needs_you', comment: 'Approve release?' }, BOT, 2000)
    let calls = 0
    const { drain, clock, notes } = makeDrain(() => store, {
      sync: async (req) =>
        ++calls === 1
          ? ok(req, 'queued', 'rcpt-q')
          : ok(req, 'failed', 'rcpt-q', 'channel_not_found')
    })
    drain.nudge()
    await flush()
    expect(store.slackIntentsDirty()).toEqual([])
    expect(clock.active()).toBe(1)
    await clock.advance(50)
    expect(calls).toBe(2)
    expect(notes[0]?.text).toContain('channel_not_found')
    expect(clock.active()).toBe(0)

    const uid2 = addItem(store, 'Choose target')
    const dup = [{ label: '/Users/dev/a/app.json' }, { label: '/Users/dev/b/app.json' }]
    store.set(
      uid2,
      { status: 'needs_you', ask: { questions: [{ prompt: 'Which?', options: dup }] } },
      BOT,
      2500
    )
    const { drain: d2, requests: r2, notes: n2 } = makeDrain(() => store)
    d2.nudge()
    await flush()
    expect([r2.length, store.slackIntentsDirty().length]).toEqual([0, 0])
    expect(n2[0]?.text).toContain('indistinguishable')
    ;[drain, d2, store].forEach((x) => x.dispose())
  })

  it('follows /clear successor sessions, refuses changed/muted bindings, and retires on unlink without new title', async () => {
    const { store } = openDb({ slackIntentsEnabled: true })
    const uid = addItem(store, 'Clear and unlink')
    store.set(uid, { status: 'needs_you', comment: 'Continue?' }, BOT, 2000)
    let currentLink: typeof LIVE_LINK | null = { ...LIVE_LINK }
    const { drain, requests } = makeDrain(() => store, { linkOfChat: async () => currentLink })
    drain.nudge()
    await flush()
    expect(requests.map((r) => r.state)).toEqual(['open'])

    const gone = new GoneChats({
      store: {
        getRepos: () => [],
        getAllWorktreeMeta: () => ({}),
        getWorktreeMeta: () => undefined,
        setWorktreeMeta: () => undefined
      },
      released: () => {},
      onUnlinked: (dropped) => void drain.onUnlinked(dropped)
    })
    gone.release({ source: 'slack', externalId: THREAD_ID })
    await flush()
    expect(requests[1]).toMatchObject({
      state: 'terminal',
      itemUid: uid,
      cycle: requests[0]!.cycle,
      revision: 2,
      reason: 'moved_on'
    })
    expect('title' in requests[1]!).toBe(false)

    const uid2 = addItem(store, 'Missed unlink')
    store.set(uid2, { status: 'needs_you', comment: 'Still there?' }, BOT, 3000)
    currentLink = { ...LIVE_LINK, muted: true }
    await drain.startRecovery()
    await flush()
    expect(requests.filter((r) => r.itemUid === uid2).map((r) => r.state)).toEqual(['terminal'])
    expect(store.slackIntentsDirty()).toEqual([])
    ;[drain, store].forEach((x) => x.dispose())
  })

  it('aborts in-flight syncs on profile/account switch and resumes on hello without busy-waiting', async () => {
    const { store } = openDb({ slackIntentsEnabled: true })
    const uid = addItem(store, 'Switch safety')
    store.set(uid, { status: 'needs_you', comment: 'Ready?' }, BOT, 2000)
    let aborted = false
    let releaseFirst!: () => void
    const firstStarted = new Promise<void>((r) => void (releaseFirst = r))
    let account: string | null = 'acct-1'
    let callNum = 0
    const { drain } = makeDrain(() => store, {
      accountId: () => account,
      sync: async (req, signal) =>
        ++callNum === 1
          ? await new Promise<ConnectorResult<ConnectorItemAskSyncResponse>>((resolve) => {
              signal.addEventListener(
                'abort',
                () => (
                  (aborted = true),
                  resolve({ ok: false, status: null, error: null, retryAfterMs: null })
                )
              )
              releaseFirst()
            })
          : ok(req, 'posted')
    })
    drain.nudge()
    await firstStarted
    account = 'acct-2'
    drain.resetForSwitch()
    await flush()
    expect([aborted, store.slackIntentsDirty().length]).toEqual([true, 1])
    drain.onHello()
    await flush()
    expect(callNum).toBe(1)
    account = 'acct-1'
    drain.onHello()
    await flush()
    expect([callNum, store.slackIntentsDirty().length]).toEqual([2, 0])
    ;[drain, store].forEach((x) => x.dispose())
  })

  it('prevents 0ms backoff spins on 401/paused, defers unavailable links, cancels stale confirms, and paginates past 100 rows', async () => {
    const { store } = openDb({ slackIntentsEnabled: true })
    const uid = addItem(store, 'No spin')
    store.set(uid, { status: 'needs_you', comment: 'Check?' }, BOT, 2000)
    let attempt = 0
    let paused = false
    const linkCalls = vi.fn(
      async (): Promise<typeof LIVE_LINK | null | 'unavailable'> => 'unavailable'
    )
    const { drain, clock } = makeDrain(() => store, {
      bot: (id) =>
        id === BOT.botId ? { id, paused, notifications: { needsPermission: true } } : undefined,
      linkOfChat: linkCalls,
      sync: async (req) =>
        ++attempt === 1
          ? { ok: false, status: 500, error: 'boom', retryAfterMs: null }
          : attempt === 2
            ? { ok: false, status: 401, error: 'signed_out', retryAfterMs: null }
            : ok(req, req.state === 'terminal' ? 'retired' : 'queued', 'rcpt-live')
    })
    await drain.startRecovery()
    await flush()
    expect(store.slackIntentsForItem(uid)[0]!.state).toBe('open')
    linkCalls.mockImplementation(async () => LIVE_LINK)
    drain.nudge()
    await flush()
    await clock.advance(100)
    expect([attempt, clock.active()]).toEqual([2, 0])
    paused = true
    linkCalls.mockClear()
    drain.onHello()
    await flush()
    expect(linkCalls).not.toHaveBeenCalled()
    paused = false
    let resolveConfirm!: (res: ConnectorResult<ConnectorItemAskSyncResponse>) => void
    const {
      drain: d2,
      clock: c2,
      notes: n2
    } = makeDrain(() => store, {
      sync: async (req) =>
        req.state === 'terminal'
          ? ok(req, 'retired')
          : attempt++ === 2
            ? ok(req, 'queued', 'rcpt-q2')
            : await new Promise((r) => void (resolveConfirm = r))
    })
    d2.nudge()
    await flush()
    const cycle = store.get(uid)!.questionEvent!
    await c2.advance(50)
    store.ownerComment(uid, 'Done', OWNER, [], 2500)
    d2.nudge()
    await flush()
    resolveConfirm(ok({ cycle, revision: 1 }, 'failed', 'rcpt-q2', 'late'))
    await flush()
    expect([d2.receiptOf(uid, cycle), n2.length]).toEqual([undefined, 0])
    for (let i = 0; i < 105; i++) {
      const id = addItem(
        store,
        `Item ${i}`,
        { ...ORIGIN, accountId: i < 100 ? 'acct-old' : 'acct-1' },
        3000 + i
      )
      store.set(id, { status: 'needs_you', comment: `Ask ${i}?` }, BOT, 4000 + i)
    }
    const { drain: d3, requests: r3 } = makeDrain(() => store)
    d3.nudge()
    await flush(60)
    expect([r3.length, store.slackIntentsDirtyPage('acct-1', 'host-1').length]).toEqual([5, 0])
    ;[drain, d2, d3, store].forEach((x) => x.dispose())
  })

  it('defaults off, enables live on toggle without retroactive spam, and retires open intents with continue_in_orca on disable', async () => {
    const { store } = openDb()
    // Default OFF: asking an item creates zero intents.
    const earlierUid = addItem(store, 'Asked while off', ORIGIN, 1500)
    store.set(earlierUid, { status: 'needs_you', comment: 'Should stay in Orca?' }, BOT, 1600)
    expect(store.slackIntentsDirty()).toEqual([])

    // Toggle OFF -> ON: new ask creates an intent; older already-open item is not retroactively spammed.
    let cloudHasFeature = false
    let enabled = true
    store.setSlackIntentsEnabled(true)
    const uid = addItem(store, 'Gated activation', ORIGIN, 1900)
    store.set(uid, { status: 'needs_you', comment: 'Ready to ship?' }, BOT, 2000)
    expect(store.slackIntentsForItem(earlierUid)).toEqual([])

    const { drain, requests } = makeDrain(() => store, {
      enabled: () => enabled,
      cloudFeatures: () =>
        cloudHasFeature ? new Set([CONNECTOR_ITEM_ASK_CARD_FEATURE]) : new Set()
    })

    // Without cloud advertisement, opted-in host sends nothing.
    drain.nudge()
    await flush()
    expect(requests).toEqual([])

    // Once both peers advertise item.ask.card and hello answers, the open sync proceeds immediately.
    cloudHasFeature = true
    drain.onHello()
    await flush()
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ itemUid: uid, state: 'open' })

    // Toggle ON -> OFF: stops new intents and immediately retires currently open intents with continue_in_orca.
    enabled = false
    store.setSlackIntentsEnabled(false)
    await drain.onDisabled()
    await flush()
    expect(requests).toHaveLength(2)
    expect(requests[1]).toMatchObject({
      itemUid: uid,
      state: 'terminal',
      reason: 'continue_in_orca'
    })
    expect(store.slackIntentsDirty()).toEqual([])

    const uid2 = addItem(store, 'Suppressed open', ORIGIN, 2500)
    store.set(uid2, { status: 'needs_you', comment: 'Should not open?' }, BOT, 2600)
    drain.nudge()
    await flush()
    expect(store.slackIntentsForItem(uid2)).toEqual([])
    expect(requests).toHaveLength(2)
    ;[drain, store].forEach((x) => x.dispose())
  })

  it('retires leftover open intents with continue_in_orca on startup recovery when disabled', async () => {
    const { path, store } = openDb({ slackIntentsEnabled: true })
    const postedUid = addItem(store, 'Posted before crash', ORIGIN, 1000)
    store.set(postedUid, { status: 'needs_you', comment: 'Ship now?' }, BOT, 1100)
    const postedCycle = store.get(postedUid)!.questionEvent!
    store.ackSlackIntent(postedUid, postedCycle, 1)
    const unackedUid = addItem(store, 'In-flight before crash', ORIGIN, 1200)
    store.set(unackedUid, { status: 'needs_you', comment: 'Also check this?' }, BOT, 1300)
    const otherHostUid = addItem(store, 'Another host card', { ...ORIGIN, hostId: 'host-2' }, 1400)
    store.set(otherHostUid, { status: 'needs_you', comment: 'Other host?' }, BOT, 1500)
    store.dispose()

    const reopened = BotItemsStore.open(path, { slackIntentsEnabled: false })
    const { drain, requests } = makeDrain(() => reopened, { enabled: () => false })
    await drain.startRecovery()
    await flush()

    expect(requests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          itemUid: postedUid,
          cycle: postedCycle,
          state: 'terminal',
          reason: 'continue_in_orca'
        }),
        expect.objectContaining({
          itemUid: unackedUid,
          state: 'terminal',
          reason: 'continue_in_orca'
        })
      ])
    )
    expect(requests).toHaveLength(2)
    expect(reopened.slackIntentsDirtyPage('acct-1', 'host-1')).toEqual([])
    expect(reopened.slackIntentsForItem(otherHostUid)[0]?.state).toBe('open')

    await drain.startRecovery()
    await flush()
    expect(requests).toHaveLength(2)
    ;[drain, reopened].forEach((x) => x.dispose())
  })

  it('defers open intents while replyPending, ignores unrelated settles, posts all after settle, and never defers terminal intents', async () => {
    const { store } = openDb({ slackIntentsEnabled: true })
    const uid1 = addItem(store, 'First question', ORIGIN, 1000)
    const uid2 = addItem(store, 'Second question', ORIGIN, 1050)
    store.set(uid1, { status: 'needs_you', comment: 'Ship A?' }, BOT, 1100)
    store.set(uid2, { status: 'needs_you', comment: 'Ship B?' }, BOT, 1150)

    let pending = true
    let probes = 0
    const { drain, clock, requests } = makeDrain(() => store, {
      replyPending: () => {
        probes += 1
        return pending
      }
    })

    drain.nudge()
    await flush()
    expect(requests).toEqual([])
    expect(store.slackIntentsDirty()).toHaveLength(2)
    expect(clock.active()).toBe(0)
    const probesAfterDefer = probes

    // Unrelated externalId is an O(1) no-op and does not wake the drain.
    drain.onConversationSettled('T1:C1:9999.9:UBOT1')
    await flush()
    expect(probes).toBe(probesAfterDefer)
    expect(requests).toEqual([])

    // Terminal retirement is never blocked even while replyPending is true.
    const termUid = addItem(store, 'Retire immediately', ORIGIN, 1200)
    store.set(termUid, { status: 'needs_you', comment: 'Old?' }, BOT, 1250)
    const termCycle = store.get(termUid)!.questionEvent!
    store.ackSlackIntent(termUid, termCycle, 1)
    store.set(termUid, { status: 'done' }, BOT, 1300)
    drain.nudge()
    await flush()
    expect(requests).toEqual([
      expect.objectContaining({ itemUid: termUid, cycle: termCycle, state: 'terminal' })
    ])

    // Once the reply settles, waking the deferred thread posts both open cards.
    pending = false
    drain.onConversationSettled(THREAD_ID)
    await flush()
    expect(
      requests
        .filter((r) => r.state === 'open')
        .map((r) => r.itemUid)
        .sort()
    ).toEqual([uid1, uid2].sort())
    expect(store.slackIntentsDirty()).toEqual([])
    ;[drain, store].forEach((x) => x.dispose())
  })

  it('does not post early when replyPending throws and still wakes when settle races mid-probe', async () => {
    const { store } = openDb({ slackIntentsEnabled: true })
    const uid = addItem(store, 'Probe error and race', ORIGIN, 1000)
    store.set(uid, { status: 'needs_you', comment: 'Proceed?' }, BOT, 1100)

    let phase: 'throw' | 'race' | 'ready' = 'throw'
    let releaseRace: ((value: boolean) => void) | null = null
    const { drain, clock, requests } = makeDrain(() => store, {
      replyPending: () => {
        if (phase === 'throw') {
          return Promise.reject(new Error('sqlite busy'))
        }
        if (phase === 'race') {
          return new Promise<boolean>((resolve) => {
            releaseRace = resolve
          })
        }
        return false
      }
    })

    // A throwing probe does not jump ahead of the reply; it backs off and retries cleanly.
    drain.nudge()
    await flush()
    expect(requests).toEqual([])
    expect(clock.active()).toBe(1)

    // Mid-probe settle race: reply settles while the probe is still awaiting a stale `true`.
    phase = 'race'
    await clock.advance(100)
    expect(releaseRace).not.toBeNull()
    phase = 'ready'
    drain.onConversationSettled(THREAD_ID)
    releaseRace!(true)
    await flush()
    expect(requests).toEqual([expect.objectContaining({ itemUid: uid, state: 'open' })])
    expect(store.slackIntentsDirty()).toEqual([])
    ;[drain, store].forEach((x) => x.dispose())
  })

  it('skips already-deferred open intents on unrelated nudges without store or probe RPCs, and re-probes on hello', async () => {
    const { store } = openDb({ slackIntentsEnabled: true })
    for (let k = 0; k < 20; k++) {
      const uid = addItem(store, `Deferred ${k}`, ORIGIN, 1000 + k)
      store.set(uid, { status: 'needs_you', comment: `Ask ${k}?` }, BOT, 2000 + k)
    }

    const calls = { get: 0, events: 0, link: 0, probe: 0 }
    let pending = true
    const trackedRemote: BotItemsRemote =
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Proxy counts store calls while delegating to the real BotItemsStore.
      new Proxy(
        {},
        {
          get: (_t, prop: string | symbol) =>
            prop === 'then'
              ? undefined
              : async (...a: unknown[]) => {
                  if (prop === 'get') {
                    calls.get += 1
                  } else if (prop === 'events') {
                    calls.events += 1
                  }
                  const fn = Reflect.get(store, prop)
                  return typeof fn === 'function' ? fn.apply(store, a) : undefined
                }
        }
      ) as BotItemsRemote

    const { drain, requests } = makeDrain(() => store, {
      existingStore: async () => trackedRemote,
      linkOfChat: async () => ((calls.link += 1), LIVE_LINK),
      replyPending: () => ((calls.probe += 1), pending)
    })

    drain.nudge()
    await flush(40)
    expect(requests).toEqual([])

    // Unrelated item-change nudge skips all 20 deferred open intents before any RPC or probe.
    calls.get = calls.events = calls.link = calls.probe = 0
    drain.nudge()
    await flush(40)
    expect(calls).toEqual({ get: 0, events: 0, link: 0, probe: 0 })
    expect(requests).toEqual([])

    // Reconnect (onHello) clears deferred state and posts once no longer pending.
    pending = false
    drain.onHello()
    await flush(60)
    expect(requests).toHaveLength(20)
    expect(store.slackIntentsDirty()).toEqual([])
    ;[drain, store].forEach((x) => x.dispose())
  })
})
