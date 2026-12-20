// End-to-end tests for zero-retention Slack question cards: periodic keepalive, reconnect refresh,
// poll refillItemAsks through ConnectorCloud + ConnectorPollClient, terminal close title/number,
// and 0-open-asks no-op against the real cloud contract schemas and wire responses.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConnectorItemAskSyncRequestSchema as CloudItemAskSyncRequestSchema } from '../../../cloud/packages/connector-contract/src/item-ask-messages'
import {
  CONNECTOR_ITEM_ASK_CARD_FEATURE,
  CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE
} from '../../shared/connector-cloud-features'
import {
  ConnectorItemAskSyncResponse,
  type ConnectorItemAskSyncRequest
} from '../../shared/connector-item-ask-contract'
import { CONNECTOR_PATHS } from '../../shared/connectors/connector-cloud-paths'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { ConnectorCloud } from '../connector-cloud/connector-cloud'
import type { ConnectorResult } from '../connector-cloud/connector-cloud-request'
import { ConnectorTurnEvents } from '../connector-cloud/connector-turn-events'
import { FakeConnectorCloud } from '../connector-cloud/fake-connector-cloud.test-fixture'
import { fakeMachine, fakeSeam } from '../connector-cloud/fake-connector-seam.test-fixture'
import {
  BotItemSlackDrain,
  SLACK_ITEM_ASK_REFRESH_INTERVAL_MS,
  type BotItemSlackDrainDeps
} from './bot-item-slack-drain'
import type { BotItemSlackOrigin } from './bot-item-slack-origin'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import type { BotItemsRemote } from './bot-items-ops'
import { BotItemsStore } from './bot-items-store'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot-zdr-1', chatId: 'chat-zdr-1' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const THREAD_ID = 'T900:C900:1800000000.000100:U9BOT'
const THREAD_URL = 'https://app.slack.com/client/T900/C900/thread/C900-1800000000.000100'
const ORIGIN: BotItemSlackOrigin = {
  accountId: 'acct-zdr',
  hostId: 'host-zdr-1',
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Proxy delegates every BotItemsRemote method directly to the real BotItemsStore in tests.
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

async function flush(n = 30): Promise<void> {
  for (let i = 0; i < n; i++) {
    await Promise.resolve()
  }
}

function createClock(t = 1_800_000_000_000) {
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

const cloudOk = (
  req: Pick<ConnectorItemAskSyncRequest, 'cycle' | 'revision' | 'itemUid'>,
  status: ConnectorItemAskSyncResponse['status'],
  error?: string
): ConnectorResult<ConnectorItemAskSyncResponse> => ({
  ok: true,
  value: {
    status,
    cycle: req.cycle,
    revision: req.revision,
    receiptId: `item-ask:host-zdr-1:bot-zdr-1:${req.itemUid}:${req.cycle}`,
    ...(error ? { error } : {})
  }
})

describe('Slack question cards under zero retention (desktop half)', () => {
  const dirs: string[] = []
  afterEach(async () => {
    vi.useRealTimers()
    await ConnectorTurnEvents.settled()
    dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
  })

  const openDb = () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-slack-zdr-'))
    dirs.push(dir)
    const path = join(dir, 'bot-items.sqlite')
    return { dir, path, store: BotItemsStore.open(path, { slackIntentsEnabled: true }) }
  }

  const addAskedItem = (
    store: BotItemsStore,
    title: string,
    comment: string,
    slackOrigin: BotItemSlackOrigin = ORIGIN,
    at = 1_000
  ) => {
    const { uid } = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'thread', title: '#ops' },
        title,
        status: 'working',
        links: [],
        startedIn: THREAD_URL,
        slackOrigin
      },
      BOT,
      at
    )
    store.set(uid, { status: 'needs_you', comment }, BOT, at + 100)
    const item = store.get(uid)!
    return { uid, number: item.number, cycle: item.questionEvent! }
  }

  const makeDrain = (store: BotItemsStore, overrides: Partial<BotItemSlackDrainDeps> = {}) => {
    const clock = createClock()
    const requests: ConnectorItemAskSyncRequest[] = []
    const warnings: unknown[] = []
    const drain = new BotItemSlackDrain({
      enabled: () => true,
      existingStore: async () => remoteOf(store),
      accountId: () => ORIGIN.accountId,
      hostId: () => ORIGIN.hostId,
      cloudFeatures: () => new Set([CONNECTOR_ITEM_ASK_CARD_FEATURE]),
      hasActiveHello: () => true,
      bot: (id) =>
        id === BOT.botId
          ? { id, paused: false, notifications: { needsPermission: true } }
          : undefined,
      linkOfChat: async () => LIVE_LINK,
      sync: async (req) => {
        expect(CloudItemAskSyncRequestSchema.safeParse(req).success).toBe(true)
        requests.push(req)
        return cloudOk(req, req.state === 'terminal' ? 'retired' : 'posted')
      },
      note: async () => {},
      now: clock.now,
      setTimer: clock.setTimer,
      retryDelaysMs: [100, 200],
      confirmDelaysMs: [50, 100],
      warn: (e) => void warnings.push(e),
      ...overrides
    })
    return { drain, clock, requests, warnings }
  }

  it('re-sends acked open cards on reconnect and every 20 minutes with refresh: true without mutating local state', async () => {
    const { store } = openDb()
    const open = addAskedItem(
      store,
      'Review /Users/dev/repo/src/config.ts',
      'Apply /Users/dev/repo/migrations/001.sql?'
    )
    const unacked = addAskedItem(store, 'Unacked ask', 'Pending first post?', ORIGIN, 2_000)
    const otherAcct = addAskedItem(
      store,
      'Other account ask',
      'Should not leak?',
      { ...ORIGIN, accountId: 'acct-other' },
      3_000
    )
    const otherHost = addAskedItem(
      store,
      'Other host ask',
      'Wrong host?',
      { ...ORIGIN, hostId: 'host-other' },
      4_000
    )
    // Mark open, otherAcct, and otherHost as already posted/acked; leave unacked dirty.
    store.ackSlackIntent(open.uid, open.cycle, 1)
    store.ackSlackIntent(otherAcct.uid, otherAcct.cycle, 1)
    store.ackSlackIntent(otherHost.uid, otherHost.cycle, 1)

    let activeHello = true
    let syncStep = 0
    const replyPending = vi.fn(() => true)
    const dbCalls: string[] = []
    const { drain, clock, requests, warnings } = makeDrain(store, {
      existingStore: async () => remoteOf(store, (p) => void dbCalls.push(p)),
      hasActiveHello: () => activeHello,
      replyPending,
      sync: async (req) => {
        expect(CloudItemAskSyncRequestSchema.safeParse(req).success).toBe(true)
        requests.push(req)
        if (req.state === 'open' && req.refresh === true) {
          syncStep += 1
          if (syncStep === 1) {
            // Reconnect refresh returns queued: must NOT schedule confirm timer.
            return cloudOk(req, 'queued')
          }
          if (syncStep === 2) {
            return cloudOk(req, 'posted')
          }
          if (syncStep === 3) {
            return cloudOk(req, 'failed', 'zdr_store_unavailable')
          }
          if (syncStep === 4) {
            return { ok: false, status: 503, error: 'unavailable', retryAfterMs: null }
          }
          return cloudOk(req, 'stale')
        }
        return cloudOk(req, 'posted')
      }
    })

    // Reconnect hello refreshes only open (acked), skips unacked/otherAcct/otherHost; replyPending
    // blocks unacked in drainPass but does NOT block refreshPass.
    drain.onHello()
    await flush()
    expect(requests).toEqual([
      {
        v: 1,
        botId: BOT.botId,
        itemUid: open.uid,
        cycle: open.cycle,
        revision: 1,
        conversation: { source: 'slack', externalId: THREAD_ID },
        state: 'open',
        askEventId: open.cycle,
        itemNumber: open.number,
        title: 'Review config.ts',
        content: { mode: 'prose', text: 'Apply 001.sql?' },
        refresh: true
      }
    ])
    // Refresh never calls ackSlackIntent, bumps revision, or schedules confirm timers.
    expect(dbCalls).not.toContain('ackSlackIntent')
    expect(store.slackIntentsForItem(open.uid)[0]).toMatchObject({ revision: 1, ackedRevision: 1 })
    expect(clock.active()).toBe(1) // Only the 20-minute periodic keepalive timer.

    // 19m 59s: no periodic refresh yet; at 20m: sends refresh #2 (posted).
    await clock.advance(SLACK_ITEM_ASK_REFRESH_INTERVAL_MS - 1_000)
    expect(requests).toHaveLength(1)
    await clock.advance(1_000)
    expect(requests).toHaveLength(2)
    expect(requests[1]).toMatchObject({ itemUid: open.uid, state: 'open', refresh: true })

    // Next 20m: zdr_store_unavailable (status: 'failed') warns and still keeps the 20m schedule.
    await clock.advance(SLACK_ITEM_ASK_REFRESH_INTERVAL_MS)
    expect(requests).toHaveLength(3)
    expect(warnings).toContain('zdr_store_unavailable')

    // Next 20m: 503 warns and keeps the 20m schedule.
    await clock.advance(SLACK_ITEM_ASK_REFRESH_INTERVAL_MS)
    expect(requests).toHaveLength(4)

    // Next 20m: stale is silently ignored.
    const warnCountBeforeStale = warnings.length
    await clock.advance(SLACK_ITEM_ASK_REFRESH_INTERVAL_MS)
    expect(requests).toHaveLength(5)
    expect(warnings).toHaveLength(warnCountBeforeStale)

    // While offline (no active hello), periodic timer skips cleanly with zero requests and stops.
    activeHello = false
    await clock.advance(SLACK_ITEM_ASK_REFRESH_INTERVAL_MS)
    expect(requests).toHaveLength(5)
    expect(clock.active()).toBe(0)

    // Unacked intent was never sent as a refresh.
    expect(requests.some((r) => r.itemUid === unacked.uid)).toBe(false)
    drain.dispose()
    store.dispose()
  })

  it('wires poll refillItemAsks: true through real ConnectorCloud and ConnectorPollClient, coalescing bursts', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
      now: 1_800_000_000_000
    })
    const { dir, store } = openDb()
    const first = addAskedItem(store, 'First ZDR card', 'Approve deploy A?', ORIGIN, 1_000)
    const second = addAskedItem(store, 'Second ZDR card', 'Approve deploy B?', ORIGIN, 2_000)
    store.ackSlackIntent(first.uid, first.cycle, 1)
    store.ackSlackIntent(second.uid, second.cycle, 1)

    const fake = new FakeConnectorCloud()
    fake.signedIn.add(ORIGIN.accountId)
    fake.features = [CONNECTOR_ITEM_ASK_CARD_FEATURE]

    const wireItemAsks: ConnectorItemAskSyncRequest[] = []
    let releaseHold: (() => void) | null = null
    let holdFirstItemAsk = false
    const cloudFetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.pathname === CONNECTOR_PATHS.itemAsks) {
        const raw: unknown = JSON.parse(String(init?.body ?? 'null'))
        const parsed = CloudItemAskSyncRequestSchema.safeParse(raw)
        if (!parsed.success) {
          return Response.json({ error: 'invalid_request' }, { status: 400 })
        }
        wireItemAsks.push(parsed.data)
        if (holdFirstItemAsk) {
          holdFirstItemAsk = false
          await new Promise<void>((resolve) => void (releaseHold = resolve))
        }
        return Response.json(
          {
            status: 'posted',
            cycle: parsed.data.cycle,
            revision: parsed.data.revision,
            receiptId: `item-ask:${ORIGIN.hostId}:${parsed.data.botId}:${parsed.data.itemUid}:${parsed.data.cycle}`
          },
          { status: 200 }
        )
      }
      return await fake.fetch(input, init)
    }

    const seam = fakeSeam()
    const machine = fakeMachine(() => seam)
    machine.itemAnswer = async () => ({ outcome: 'accepted' })
    machine.itemAskCardsEnabled = () => true

    let drain!: BotItemSlackDrain
    const cloud = new ConnectorCloud({
      userDataPath: dir,
      origin: fake.origin,
      machine: {
        ...machine,
        helloAnswered: () => drain.onHello()
      },
      account: () => ORIGIN.accountId,
      isFenced: () => false,
      mintFor: (account) => fake.mintFor(account),
      fetchImpl: cloudFetch,
      onRefillItemAsks: () => void drain.refreshOpenCards()
    })

    drain = new BotItemSlackDrain({
      enabled: () => true,
      existingStore: async () => remoteOf(store),
      accountId: () => cloud.signedInAccount(),
      hostId: () => ORIGIN.hostId,
      cloudFeatures: () => cloud.cloudFeatures(),
      hasActiveHello: () => cloud.hasActiveHello(),
      bot: (id) =>
        id === BOT.botId
          ? { id, paused: false, notifications: { needsPermission: true } }
          : undefined,
      linkOfChat: async () => LIVE_LINK,
      sync: async (request, signal) =>
        await cloud.call(CONNECTOR_PATHS.itemAsks, request, ConnectorItemAskSyncResponse, {
          signal,
          timeoutMs: 30_000
        }),
      note: async () => {},
      warn: () => {}
    })

    const settle = async (ms = 0) => {
      for (let i = 0; i < 40; i++) {
        await vi.advanceTimersByTimeAsync(ms / 40)
      }
    }

    cloud.connect()
    await settle()

    // Hello advertises the refresh capability alongside item.ask.card, and reconnect refreshed both cards.
    expect(fake.hellos[0]).toMatchObject({
      features: expect.arrayContaining([
        CONNECTOR_ITEM_ASK_CARD_FEATURE,
        CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE
      ])
    })
    expect(wireItemAsks).toHaveLength(2)
    expect(wireItemAsks.every((r) => r.state === 'open' && r.refresh === true)).toBe(true)

    // Cloud signals Memorystore RAM loss via poll response refillItemAsks: true.
    wireItemAsks.length = 0
    holdFirstItemAsk = true
    fake.answerPoll({
      status: 200,
      body: {
        v: 1,
        serverNow: 1_800_000_001_000,
        holdMs: 50_000,
        deliveries: [],
        refillItemAsks: true
      }
    })
    await settle()

    // Burst of additional refill polls while the first scan is still in flight coalesces to ONE scan.
    fake.answerPoll({
      status: 200,
      body: {
        v: 1,
        serverNow: 1_800_000_002_000,
        holdMs: 50_000,
        deliveries: [],
        refillItemAsks: true
      }
    })
    fake.answerPoll({
      status: 200,
      body: {
        v: 1,
        serverNow: 1_800_000_003_000,
        holdMs: 50_000,
        deliveries: [],
        refillItemAsks: true
      }
    })
    await settle()
    expect(releaseHold).not.toBeNull()
    releaseHold!()
    await settle()

    expect(wireItemAsks).toHaveLength(2)
    expect(wireItemAsks.map((r) => r.itemUid).sort()).toEqual([first.uid, second.uid].sort())
    expect(wireItemAsks.every((r) => r.state === 'open' && r.refresh === true)).toBe(true)

    // 20 minutes later, periodic keepalive runs through the real ConnectorCloud transport too.
    wireItemAsks.length = 0
    await settle(SLACK_ITEM_ASK_REFRESH_INTERVAL_MS)
    expect(wireItemAsks).toHaveLength(2)
    expect(wireItemAsks.every((r) => r.state === 'open' && r.refresh === true)).toBe(true)

    drain.dispose()
    cloud.signOutStarted()
    store.dispose()
  })

  it('sends redacted title and itemNumber on terminal close, and omits both if the item was deleted', async () => {
    const { store } = openDb()
    const live = addAskedItem(
      store,
      'Fix /Users/dev/work/app/index.ts bug',
      'Ship fix now?',
      ORIGIN,
      1_000
    )
    store.ackSlackIntent(live.uid, live.cycle, 1)
    store.ownerComment(live.uid, 'Yes, ship it', OWNER, [], 1_500)

    const deleted = addAskedItem(store, 'Temp item', 'Still needed?', ORIGIN, 2_000)
    store.ackSlackIntent(deleted.uid, deleted.cycle, 1)
    store.set(deleted.uid, { status: 'canceled', reason: 'no longer needed' }, BOT, 2_500)

    const baseRemote = remoteOf(store)
    const deletedStore = new Proxy(baseRemote, {
      get: (target, prop: string | symbol) =>
        prop === 'get'
          ? async (uid: string) => (uid === deleted.uid ? null : await target.get(uid))
          : Reflect.get(target, prop)
    })
    const { drain, requests } = makeDrain(store, {
      existingStore: async () => deletedStore
    })

    drain.nudge()
    await flush()

    const liveTerm = requests.find((r) => r.itemUid === live.uid)
    expect(liveTerm).toEqual({
      v: 1,
      botId: BOT.botId,
      itemUid: live.uid,
      cycle: live.cycle,
      revision: 2,
      conversation: { source: 'slack', externalId: THREAD_ID },
      state: 'terminal',
      reason: 'answered',
      title: 'Fix index.ts bug',
      itemNumber: live.number
    })

    const deletedTerm = requests.find((r) => r.itemUid === deleted.uid)
    expect(deletedTerm).toEqual({
      v: 1,
      botId: BOT.botId,
      itemUid: deleted.uid,
      cycle: deleted.cycle,
      revision: 2,
      conversation: { source: 'slack', externalId: THREAD_ID },
      state: 'terminal',
      reason: 'canceled'
    })
    expect('title' in deletedTerm!).toBe(false)
    expect('itemNumber' in deletedTerm!).toBe(false)

    drain.dispose()
    store.dispose()
  })

  it('is a zero-request no-op when a host has 0 open asks across hello, 20m timer, and refill', async () => {
    const { store } = openDb()
    const dbCalls: string[] = []
    const sync = vi.fn(async (req: ConnectorItemAskSyncRequest) => cloudOk(req, 'posted'))
    const { drain, clock } = makeDrain(store, {
      existingStore: async () => remoteOf(store, (p) => void dbCalls.push(p)),
      sync
    })

    drain.onHello()
    await flush()
    await clock.advance(SLACK_ITEM_ASK_REFRESH_INTERVAL_MS)
    await drain.refreshOpenCards()
    await flush()

    expect(sync).not.toHaveBeenCalled()
    expect(dbCalls).not.toContain('get')
    expect(dbCalls).not.toContain('events')

    // Clearing via resetForSwitch and onDisabled cancels the periodic timer cleanly.
    drain.resetForSwitch()
    expect(clock.active()).toBe(0)
    drain.onHello()
    await flush()
    expect(clock.active()).toBe(1)
    await drain.onDisabled()
    expect(clock.active()).toBe(0)

    drain.dispose()
    store.dispose()
  })
})
