import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CONNECTOR_ITEM_ASK_CARD_FEATURE,
  CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE,
  CONNECTOR_ITEM_ASK_CARDS_OFF_FEATURE
} from '#shared/connector-cloud-features'
import type {
  ConnectorItemAskSyncRequest,
  ConnectorItemAskSyncResponse
} from '#shared/connectors/connector-item-ask-contract'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import SyncDatabase from '../../sqlite/sync-database'
import type { ConnectorResult } from '../../connector-cloud/connector-cloud-request'
import { sanitizeSlackItemAskPayload } from '../../connector-cloud/connector-slack-text'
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

const remoteOf = (store: BotItemsStore, onCall?: (prop: string) => void): BotItemsRemote =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Proxy delegates every BotItemsRemote method directly to the real BotItemsStore instance in tests.
  new Proxy(
    {},
    {
      get: (_t, prop: string | symbol) =>
        prop === 'then'
          ? undefined
          : async (...a: unknown[]) => {
              onCall?.(String(prop))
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

  const openDb = () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-slack-drain-'))
    dirs.push(dir)
    const path = join(dir, 'bot-items.sqlite')
    return { path, store: BotItemsStore.open(path) }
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
      existingStore: async () => (store() ? remoteOf(store()!) : null),
      accountId: () => 'acct-1',
      knownAccountId: () => 'acct-1',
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

  it('redacts local paths across every modal field', () => {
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
    const { path, store } = openDb()
    const uid = addItem(store, 'Crash recovery')
    store.set(uid, { status: 'needs_you', comment: 'Deploy to staging?' }, BOT, 2000)
    store.dispose()
    const reopened = BotItemsStore.open(path)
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
    const { store } = openDb()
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

  it('aborts in-flight syncs on profile/account switch and resumes on hello without busy-waiting', async () => {
    const { store } = openDb()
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
    const { store } = openDb()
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

  const askOne = (
    store: BotItemsStore,
    title: string,
    at: number,
    labels = ['Blue', 'Green'],
    origin = ORIGIN
  ) => {
    const uid = addItem(store, title, origin)
    const question = { prompt: 'Which one?', options: labels.map((label) => ({ label })) }
    store.set(uid, { status: 'needs_you', ask: { questions: [question] } }, BOT, at)
    return uid
  }

  it('never asks later what the cloud refused, and still closes an open card with its choice while cards are off', async () => {
    const { store } = openDb()
    const features = new Set([CONNECTOR_ITEM_ASK_CARD_FEATURE])
    let refusing = false
    let hellos = 0
    const { drain, requests, notes } = makeDrain(() => store, {
      cloudFeatures: () => features,
      refreshCloudFeatures: () => (hellos += 1),
      sync: async (req) => {
        requests.push(req)
        return refusing && req.state === 'open'
          ? ok(req, 'failed', undefined, 'cards_off')
          : ok(req, req.state === 'terminal' ? 'retired' : 'posted', 'rcpt')
      }
    })
    const open = askOne(store, 'Open card', 2000)
    drain.nudge()
    await flush()
    refusing = true
    const before = [
      askOne(store, 'Asked before the next hello', 2100),
      askOne(store, 'Asked in the same turn', 2110)
    ]
    expect(await Promise.all(before.map(drain.cardComes))).toEqual([true, true])
    drain.nudge()
    await flush()
    // Both are only in Orca, and one fresh hello asks what the cloud offers now.
    expect([notes.length, hellos]).toEqual([2, 1])
    expect(requests.filter((r) => r.state === 'terminal')).toEqual([])
    features.add(CONNECTOR_ITEM_ASK_CARDS_OFF_FEATURE)
    drain.onHello()
    const later = askOne(store, 'Asked while off', 2200)
    expect(await drain.cardComes(later)).toBe(false)
    store.ownerComment(open, 'Green', OWNER, [], 2300)
    drain.nudge()
    await flush()
    expect(requests.filter((r) => r.itemUid === later && r.state === 'open')).toEqual([])
    expect(requests.find((r) => r.itemUid === open && r.state === 'terminal')).toMatchObject({
      reason: 'answered',
      answer: { askEventId: store.slackIntentsForItem(open)[0]!.cycle, picks: [[1]] }
    })
    features.delete(CONNECTOR_ITEM_ASK_CARDS_OFF_FEATURE)
    refusing = false
    requests.length = 0
    drain.onHello()
    await flush()
    expect(requests.filter((r) => r.state === 'open')).toEqual([])
    ;[drain, store].forEach((x) => x.dispose())
  })

  it('promises a card only for a question it then posts, and never posts one it did not promise', async () => {
    const { store } = openDb()
    let wanted = false
    const { drain, requests } = makeDrain(() => store, {
      bot: (id) => ({ id, paused: false, notifications: { needsPermission: wanted } })
    })
    const unwanted = askOne(store, 'Asked with its notifications off', 1900)
    expect(await drain.cardComes(unwanted)).toBe(false)
    wanted = true
    const files = ['/Users/ada/one/c.json', '/Users/ada/two/c.json']
    const elsewhere = { ...ORIGIN, hostId: 'host-2' }
    const uids = {
      plain: askOne(store, 'Plain', 2000),
      alike: askOne(store, 'Files with one name', 2100, files),
      copied: askOne(store, 'From another computer', 2200, undefined, elsewhere),
      owners: addItem(store, 'Given to the owner')
    }
    store.reassign(uids.owners, { kind: 'owner' }, BOT, {}, 2300)
    store.set(uids.owners, { status: 'needs_you', comment: 'Ready?' }, BOT, 2400)
    const promised: string[] = []
    for (const [name, uid] of Object.entries(uids)) {
      if (await drain.cardComes(uid)) {
        promised.push(name)
      }
    }
    expect(promised).toEqual(['plain'])
    drain.nudge()
    drain.onHello()
    await flush()
    expect(requests.filter((r) => r.state === 'open').map((r) => r.itemUid)).toEqual([uids.plain])
    // A cloud without cards is sent nothing, whatever was asked before its first hello.
    const other = openDb().store
    askOne(other, 'Before the hello', 3000)
    const old = makeDrain(() => other, { cloudFeatures: () => new Set() })
    old.drain.nudge()
    await flush()
    old.drain.onHello()
    await flush()
    expect([old.requests, other.slackIntentsOpen()]).toEqual([[], []])
    ;[old.drain, other, drain, store].forEach((x) => x.dispose())
  })

  it('promises no card for a plain comment while an older question has its card open', async () => {
    const { store } = openDb()
    const { drain, requests } = makeDrain(() => store)
    const uid = askOne(store, 'Page', 2000)
    expect(await drain.cardComes(uid)).toBe(true)
    drain.nudge()
    await flush()
    store.set(uid, { status: 'needs_you', comment: 'And who signs it off?' }, BOT, 2100)
    expect(await drain.cardComes(uid)).toBe(false)
    drain.nudge()
    await flush()
    // The older card is neither closed nor reworded.
    expect(requests.map((r) => r.state)).toEqual(['open'])
    expect(store.slackIntentsOpen()).toHaveLength(1)
    ;[drain, store].forEach((x) => x.dispose())
  })

  it('keeps a saved question when the check for its card fails, and still sends the card', async () => {
    const { store } = openDb()
    const uid = askOne(store, 'Page', 2000)
    let fails = ''
    const { drain, requests } = makeDrain(() => store, {
      existingStore: async () =>
        remoteOf(store, (op) => {
          if (op === fails) {
            throw new Error('database is busy')
          }
        }),
      warn: () => {}
    })
    fails = 'slackIntentsForItem'
    expect(await drain.cardComes(uid)).toBe(true)
    fails = ''
    drain.nudge()
    await flush()
    expect(requests.map((r) => r.state)).toEqual(['open'])
    ;[drain, store].forEach((x) => x.dispose())
  })

  it('never takes back a newer question for the one it replaced', async () => {
    const { store } = openDb()
    const uid = askOne(store, 'Page', 2000, ['/Users/ada/one/c.json', '/Users/ada/two/c.json'])
    const ask = { questions: [{ prompt: 'Then which color?', options: [{ label: 'Blue' }] }] }
    let replaced = false
    const { drain, requests } = makeDrain(() => store, {
      existingStore: async () =>
        remoteOf(store, (op) => {
          if (op === 'retireSlackIntents' && !replaced) {
            replaced = true
            store.set(uid, { status: 'needs_you', ask }, BOT, 2100)
          }
        })
    })
    expect(await drain.cardComes(uid)).toBe(true)
    drain.nudge()
    await flush()
    expect(requests).toMatchObject([
      { state: 'open', content: { questions: [{ prompt: 'Then which color?' }] } }
    ])
    ;[drain, store].forEach((x) => x.dispose())
  })

  it('never sends a title given in another chat when it closes a card', async () => {
    const { store } = openDb()
    const { drain, requests } = makeDrain(() => store)
    const uid = askOne(store, 'Page', 2000)
    drain.nudge()
    await flush()
    const elsewhere = { ...BOT, chatId: 'private-chat' }
    store.set(uid, { title: 'Page for Ada, who leaves', status: 'working' }, elsewhere, 2100)
    drain.nudge()
    await flush()
    expect(requests.map((r) => r.state)).toEqual(['open', 'terminal'])
    expect(JSON.stringify(requests)).not.toContain('Ada')
    ;[drain, store].forEach((x) => x.dispose())
  })

  it('sends nothing while the items file is read-only, as nothing sent could be noted', async () => {
    const { path, store } = openDb()
    askOne(store, 'Page', 2000)
    const readOnly = BotItemsStore.openReadOnly(path)!
    const { drain, requests } = makeDrain(() => readOnly)
    drain.nudge()
    await flush(200)
    expect(requests).toEqual([])
    ;[drain, readOnly, store].forEach((x) => x.dispose())
  })

  it('keeps the title an open card was asked with until a new question is asked', async () => {
    const { store } = openDb()
    let replying = true
    const { drain, requests } = makeDrain(() => store, {
      cloudFeatures: () =>
        new Set([CONNECTOR_ITEM_ASK_CARD_FEATURE, CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE]),
      replyPending: () => replying
    })
    const rename = (title: string, at: number) =>
      store.set(uid, { title }, { ...BOT, chatId: 'chat-other' }, at)
    const uid = askOne(store, 'Sample page', 2000)
    drain.nudge()
    await flush()
    // Renamed before the card went out, and once more while it is open.
    rename('Renamed once', 2100)
    replying = false
    drain.onConversationSettled()
    await flush()
    rename('Renamed twice', 2200)
    drain.refreshOpenCards()
    await flush()
    store.set(uid, { title: 'New page', status: 'needs_you', comment: 'Ready?' }, BOT, 2300)
    store.ownerComment(uid, 'Blue', OWNER, [], 2400)
    store.set(uid, { status: 'needs_you', comment: 'And now?' }, BOT, 2500)
    drain.nudge()
    await flush()
    expect(
      requests.flatMap((r) => (r.state === 'open' ? [[r.title, r.refresh === true]] : []))
    ).toEqual([
      ['Sample page', false],
      ['Sample page', true],
      ['New page', false]
    ])
    ;[drain, store].forEach((x) => x.dispose())
  })

  it("names an item's number when its title at the question was not saved", async () => {
    const { path, store } = openDb()
    const { drain, requests } = makeDrain(() => store)
    const uid = askOne(store, 'Sample page', 2000)
    store.set(uid, { title: 'Renamed' }, BOT, 2100)
    const raw = new SyncDatabase(path)
    raw.exec("UPDATE item_events SET data = json_remove(data, '$.fields.title.from')")
    raw.close()
    drain.nudge()
    await flush()
    expect(requests).toMatchObject([{ state: 'open', title: 'Item #1' }])
    ;[drain, store].forEach((x) => x.dispose())
  })

  it('closes a card answered by typing as answered, naming its question and no choice', async () => {
    const { store } = openDb()
    const { drain, requests } = makeDrain(() => store)
    const uid = askOne(store, 'Page', 2000)
    const askEventId = store.get(uid)!.questionEvent!
    drain.nudge()
    await flush()
    store.set(uid, { status: 'working' }, BOT, 2100)
    drain.nudge()
    await flush()
    expect(requests.at(-1)).toMatchObject({
      state: 'terminal',
      reason: 'answered',
      answer: { askEventId, picks: [] }
    })
    ;[drain, store].forEach((x) => x.dispose())
  })

  it('sends the choice for an item answered while it was snoozed', async () => {
    const { store } = openDb()
    const uid = addItem(store, 'Snoozed')
    const question = { prompt: 'Which color?', options: [{ label: 'Blue' }, { label: 'Green' }] }
    store.set(uid, { status: 'needs_you', ask: { questions: [question] } }, BOT, 2000)
    const { drain, requests } = makeDrain(() => store)
    drain.nudge()
    await flush()
    store.ownerSnooze({ items: [{ uid, othersLastEventId: 99 }], until: 9_000_000 }, OWNER, 2100)
    store.ownerComment(uid, 'Green', OWNER, [], 2200)
    drain.nudge()
    await flush()
    expect(requests.at(-1)).toMatchObject({ reason: 'answered', answer: { picks: [[1]] } })
    ;[drain, store].forEach((x) => x.dispose())
  })
})
