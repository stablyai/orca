// Tests for Slack question-card refresh wire shape, close metadata, refill polling, and 0-asks no-op.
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
import { BotItemSlackDrain, type BotItemSlackDrainDeps } from './bot-item-slack-drain'
import { SLACK_ITEM_ASK_REFRESH_INTERVAL_MS } from './bot-item-slack-drain-refresh'
import type { BotItemSlackOrigin } from './bot-item-slack-origin'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import type { BotItemsRemote } from './bot-items-ops'
import { BotItemsStore } from './bot-items-store'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot-card-1', chatId: 'chat-card-1' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const THREAD_ID = 'T900:C900:1800000000.000100:U9BOT'
const THREAD_URL = 'https://app.slack.com/client/T900/C900/thread/C900-1800000000.000100'
const ORIGIN: BotItemSlackOrigin = {
  accountId: 'acct-cards',
  hostId: 'host-cards-1',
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
const REFRESH_FEATURES = new Set([
  CONNECTOR_ITEM_ASK_CARD_FEATURE,
  CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE
])

const remoteOf = (store: BotItemsStore): BotItemsRemote =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Proxy delegates every BotItemsRemote method directly to the real BotItemsStore in tests.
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
    receiptId: `item-ask:host-cards-1:bot-card-1:${req.itemUid}:${req.cycle}`,
    ...(error ? { error } : {})
  }
})

describe('Slack question-card refresh and close metadata', () => {
  const dirs: string[] = []
  afterEach(async () => {
    vi.useRealTimers()
    await ConnectorTurnEvents.settled()
    dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
  })

  const openDb = () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-slack-refresh-'))
    dirs.push(dir)
    return {
      dir,
      store: BotItemsStore.open(join(dir, 'bot-items.sqlite'), { slackIntentsEnabled: true })
    }
  }

  const addAskedItem = (store: BotItemsStore, title: string, comment: string, at = 1_000) => {
    const { uid } = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'thread', title: '#ops' },
        title,
        status: 'working',
        links: [],
        startedIn: THREAD_URL,
        slackOrigin: ORIGIN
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
    const drain = new BotItemSlackDrain({
      enabled: () => true,
      existingStore: async () => remoteOf(store),
      accountId: () => ORIGIN.accountId,
      knownAccountId: () => ORIGIN.accountId,
      hostId: () => ORIGIN.hostId,
      cloudFeatures: () => REFRESH_FEATURES,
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
      warn: () => {},
      ...overrides
    })
    return { drain, clock, requests }
  }

  it('drains before refresh, gates refresh on cloud feature, arms timer across mid-session enable, and reruns mid-pass refills', async () => {
    const { store } = openDb()
    const open = addAskedItem(
      store,
      'Review /Users/dev/repo/src/config.ts',
      'Apply /Users/dev/repo/scripts/check.sh?',
      1_000
    )
    store.ackSlackIntent(open.uid, open.cycle, 1)
    const fresh = addAskedItem(store, 'Fresh ask', 'Ship now?', 2_000)

    // Old cloud without item.ask.card.refresh receives zero refresh requests.
    const oldCloud = makeDrain(store, {
      cloudFeatures: () => new Set([CONNECTOR_ITEM_ASK_CARD_FEATURE])
    })
    oldCloud.drain.onHello()
    await flush()
    expect(oldCloud.requests.map((r) => [r.itemUid, r.state, 'refresh' in r && r.refresh])).toEqual(
      [[fresh.uid, 'open', false]]
    )
    oldCloud.drain.dispose()

    // New cloud: drain runs first on hello, then refresh sends redacted open payload with refresh: true.
    const fresh2 = addAskedItem(store, 'Second fresh ask', 'Run build?', 3_000)
    let enabled = false
    let holdRefresh = false
    let releaseRefresh: (() => void) | null = null
    const { drain, clock, requests } = makeDrain(store, {
      enabled: () => enabled,
      sync: async (req) => {
        expect(CloudItemAskSyncRequestSchema.safeParse(req).success).toBe(true)
        requests.push(req)
        if (holdRefresh && req.state === 'open' && req.refresh === true) {
          holdRefresh = false
          await new Promise<void>((resolve) => void (releaseRefresh = resolve))
        }
        return cloudOk(req, 'posted')
      }
    })

    // Hello while cards are disabled arms the 20m timer without sending any refreshes yet.
    drain.onHello()
    await flush()
    expect(requests).toEqual([])

    // Enabling mid-session without a new hello refreshes on the next 20m tick.
    enabled = true
    await clock.advance(SLACK_ITEM_ASK_REFRESH_INTERVAL_MS)
    expect(requests.find((r) => r.itemUid === open.uid)).toEqual({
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
      content: { mode: 'prose', text: 'Apply check.sh?' },
      refresh: true
    })

    // On hello with a dirty ask present, normal drain posts fresh2 before refresh runs.
    requests.length = 0
    drain.onHello()
    await flush()
    expect(requests[0]).toMatchObject({ itemUid: fresh2.uid, state: 'open' })
    expect('refresh' in requests[0]!).toBe(false)
    expect(requests.slice(1).every((r) => r.state === 'open' && r.refresh === true)).toBe(true)

    // A refill arriving mid-refresh triggers one follow-up pass instead of being dropped.
    requests.length = 0
    holdRefresh = true
    drain.refreshOpenCards()
    await flush()
    expect(releaseRefresh).not.toBeNull()
    drain.refreshOpenCards()
    releaseRefresh!()
    await flush()
    const openRefreshes = requests.filter(
      (r) => r.itemUid === open.uid && r.state === 'open' && r.refresh === true
    )
    expect(openRefreshes).toHaveLength(2)

    drain.dispose()
    store.dispose()
  })

  it('wires poll refillItemAsks: true through ConnectorCloud and ConnectorPollClient', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
      now: 1_800_000_000_000
    })
    const { dir, store } = openDb()
    const card = addAskedItem(store, 'Refill card', 'Approve deploy?', 1_000)
    store.ackSlackIntent(card.uid, card.cycle, 1)

    const fake = new FakeConnectorCloud()
    fake.signedIn.add(ORIGIN.accountId)
    fake.features = [CONNECTOR_ITEM_ASK_CARD_FEATURE, CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE]

    const wireItemAsks: ConnectorItemAskSyncRequest[] = []
    const cloudFetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.pathname === CONNECTOR_PATHS.itemAsks) {
        const parsed = CloudItemAskSyncRequestSchema.safeParse(
          JSON.parse(String(init?.body ?? 'null'))
        )
        if (!parsed.success) {
          return Response.json({ error: 'invalid_request' }, { status: 400 })
        }
        wireItemAsks.push(parsed.data)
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
      machine: { ...machine, helloAnswered: () => drain.onHello() },
      account: () => ORIGIN.accountId,
      isFenced: () => false,
      mintFor: (account) => fake.mintFor(account),
      fetchImpl: cloudFetch,
      onRefillItemAsks: () => drain.refreshOpenCards()
    })

    drain = new BotItemSlackDrain({
      enabled: () => true,
      existingStore: async () => remoteOf(store),
      accountId: () => cloud.signedInAccount(),
      knownAccountId: () => cloud.knownAccount(),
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
    expect(fake.hellos[0]).toMatchObject({
      features: expect.arrayContaining([
        CONNECTOR_ITEM_ASK_CARD_FEATURE,
        CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE
      ])
    })
    expect(wireItemAsks).toHaveLength(1)

    wireItemAsks.length = 0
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
    expect(wireItemAsks).toHaveLength(1)
    expect(wireItemAsks[0]).toMatchObject({
      itemUid: card.uid,
      state: 'open',
      refresh: true
    })

    drain.dispose()
    cloud.signOutStarted()
    store.dispose()
  })

  it('sends redacted title and itemNumber on close, and omits both if the item was deleted', async () => {
    const { store } = openDb()
    const live = addAskedItem(store, 'Fix /Users/dev/work/app/index.ts bug', 'Ship fix?', 1_000)
    store.ackSlackIntent(live.uid, live.cycle, 1)
    store.ownerComment(live.uid, 'Yes, ship it', OWNER, [], 1_500)

    const deleted = addAskedItem(store, 'Temp item', 'Still needed?', 2_000)
    store.ackSlackIntent(deleted.uid, deleted.cycle, 1)
    store.set(deleted.uid, { status: 'canceled', reason: 'no longer needed' }, BOT, 2_500)

    const baseRemote = remoteOf(store)
    const deletedStore = new Proxy(baseRemote, {
      get: (target, prop: string | symbol) =>
        prop === 'get'
          ? async (uid: string) => (uid === deleted.uid ? null : await target.get(uid))
          : Reflect.get(target, prop)
    })
    const { drain, requests } = makeDrain(store, { existingStore: async () => deletedStore })

    drain.nudge()
    await flush()

    expect(requests.find((r) => r.itemUid === live.uid)).toEqual({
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

  it('sends zero requests when a host has 0 open asks across hello, 20m timer, and refill', async () => {
    const { store } = openDb()
    const sync = vi.fn(async (req: ConnectorItemAskSyncRequest) => cloudOk(req, 'posted'))
    const { drain, clock } = makeDrain(store, { sync })

    drain.onHello()
    await flush()
    await clock.advance(SLACK_ITEM_ASK_REFRESH_INTERVAL_MS)
    drain.refreshOpenCards()
    await flush()

    expect(sync).not.toHaveBeenCalled()
    drain.dispose()
    store.dispose()
  })

  it('recovers from transient terminal lookup errors via backoff and enforces link, cycle, feature, enablement, and rerun guards', async () => {
    const { store } = openDb()
    // 1. Transient store.get error during terminal close records a retry instead of stalling backoff.
    const term = addAskedItem(store, 'Retry close', 'Confirm?', 1_000)
    store.ackSlackIntent(term.uid, term.cycle, 1)
    store.ownerComment(term.uid, 'Yes', OWNER, [], 1_100)
    let failGetOnce = true
    const baseRemote = remoteOf(store)
    const flakyStore = new Proxy(baseRemote, {
      get: (target, prop: string | symbol) =>
        prop === 'get'
          ? async (uid: string) => {
              if (uid === term.uid && failGetOnce) {
                failGetOnce = false
                throw new Error('db worker busy')
              }
              return await target.get(uid)
            }
          : Reflect.get(target, prop)
    })
    const {
      drain: termDrain,
      clock: termClock,
      requests: termReqs
    } = makeDrain(store, {
      existingStore: async () => flakyStore,
      retryDelaysMs: [100, 200]
    })
    termDrain.nudge()
    await flush()
    expect(termReqs).toEqual([])
    await termClock.advance(100)
    expect(termReqs).toEqual([
      expect.objectContaining({
        itemUid: term.uid,
        state: 'terminal',
        title: 'Retry close',
        itemNumber: term.number
      })
    ])
    termDrain.dispose()

    // 2. Refresh skips muted links, revalidates superseded cycles mid-pass, stops when disabled/feature drops, and drains retire reruns before refresh.
    const kept = addAskedItem(store, 'Kept open', 'Keep?', 2_000)
    const superseded = addAskedItem(store, 'Superseded mid-pass', 'Old q?', 2_200)
    const blocked = addAskedItem(store, 'Blocked by stop', 'Stop?', 2_400)
    store.ackSlackIntent(kept.uid, kept.cycle, 1)
    store.ackSlackIntent(superseded.uid, superseded.cycle, 1)
    store.ackSlackIntent(blocked.uid, blocked.cycle, 1)

    let link: typeof LIVE_LINK | null = { ...LIVE_LINK, muted: true }
    const mutedDrain = makeDrain(store, { linkOfChat: async () => link })
    mutedDrain.drain.refreshOpenCards()
    await flush()
    expect(mutedDrain.requests).toEqual([])
    mutedDrain.drain.dispose()

    link = LIVE_LINK
    let enabled = true
    let features = new Set(REFRESH_FEATURES)
    let releaseFirst: (() => void) | null = null
    const { drain, requests } = makeDrain(store, {
      maxConcurrency: 1,
      enabled: () => enabled,
      cloudFeatures: () => features,
      linkOfChat: async () => link,
      sync: async (req) => {
        expect(CloudItemAskSyncRequestSchema.safeParse(req).success).toBe(true)
        requests.push(req)
        if (!releaseFirst && req.state === 'open' && req.refresh === true) {
          await new Promise<void>((resolve) => void (releaseFirst = resolve))
        }
        return cloudOk(req, req.state === 'terminal' ? 'retired' : 'posted')
      }
    })

    // Hold the first refresh (maxConcurrency=1); supersede the 2nd card mid-pass and let it skip while features stay on.
    drain.refreshOpenCards()
    await flush()
    expect(releaseFirst).not.toBeNull()
    const firstUid = requests[0]!.itemUid
    const targetToSupersede = firstUid === superseded.uid ? kept : superseded
    const remainingUid = [kept.uid, superseded.uid, blocked.uid].find(
      (id) => id !== firstUid && id !== targetToSupersede.uid
    )!
    store.ownerComment(targetToSupersede.uid, 'Done', OWNER, [], 2_500)
    store.set(targetToSupersede.uid, { status: 'needs_you', comment: 'New q?' }, BOT, 2_600)
    releaseFirst!()
    await flush()
    expect(requests.map((r) => r.itemUid).sort()).toEqual([firstUid, remainingUid].sort())
    expect(
      requests.some(
        (r) => r.itemUid === targetToSupersede.uid && r.cycle === targetToSupersede.cycle
      )
    ).toBe(false)

    // Stopping mid-pass when cards are disabled or cloud drops refresh support skips remaining queued cards.
    requests.length = 0
    releaseFirst = null
    drain.refreshOpenCards()
    await flush()
    expect(releaseFirst).not.toBeNull()
    enabled = false
    releaseFirst!()
    await flush()
    expect(requests).toHaveLength(1)

    enabled = true
    requests.length = 0
    releaseFirst = null
    drain.refreshOpenCards()
    await flush()
    expect(releaseFirst).not.toBeNull()
    features = new Set([CONNECTOR_ITEM_ASK_CARD_FEATURE])
    releaseFirst!()
    await flush()
    expect(requests).toHaveLength(1)

    // A retire-induced rerun drains the terminal close before reconnect refresh starts.
    const { store: orderStore } = openDb()
    const keptOrder = addAskedItem(orderStore, 'Kept card', 'Keep?', 4_000)
    orderStore.ackSlackIntent(keptOrder.uid, keptOrder.cycle, 1)
    const retiringOrder = addAskedItem(orderStore, 'Retire card', 'Close?', 4_100)
    orderStore.ackSlackIntent(retiringOrder.uid, retiringOrder.cycle, 1)
    orderStore.set(
      retiringOrder.uid,
      { status: 'needs_you', comment: 'Edited while unlinked?' },
      BOT,
      4_200
    )
    let firstLinkNull = true
    const { drain: orderDrain, requests: orderReqs } = makeDrain(orderStore, {
      maxConcurrency: 1,
      linkOfChat: async () => (firstLinkNull ? ((firstLinkNull = false), null) : LIVE_LINK)
    })
    orderDrain.onHello()
    await flush(60)
    const firstRefreshIdx = orderReqs.findIndex((r) => r.state === 'open' && r.refresh === true)
    const terminalIdx = orderReqs.findIndex(
      (r) => r.itemUid === retiringOrder.uid && r.state === 'terminal'
    )
    expect(terminalIdx).toBeGreaterThanOrEqual(0)
    expect(firstRefreshIdx).toBeGreaterThan(terminalIdx)

    // Re-asking while linkOfChat is pending must not send the superseded cycle as open.
    const { store: raceStore } = openDb()
    const racing = addAskedItem(raceStore, 'Slow link card', 'Old prompt?', 5_000)
    raceStore.ackSlackIntent(racing.uid, racing.cycle, 1)
    let releaseLink: ((value: typeof LIVE_LINK) => void) | null = null
    const { drain: raceDrain, requests: raceReqs } = makeDrain(raceStore, {
      linkOfChat: () => new Promise<typeof LIVE_LINK>((resolve) => void (releaseLink = resolve))
    })
    raceDrain.refreshOpenCards()
    await flush()
    expect(releaseLink).not.toBeNull()
    raceStore.ownerComment(racing.uid, 'Answered', OWNER, [], 5_100)
    raceStore.set(racing.uid, { status: 'needs_you', comment: 'New prompt?' }, BOT, 5_200)
    releaseLink!(LIVE_LINK)
    await flush()
    expect(raceReqs).toEqual([])

    raceDrain.dispose()
    raceStore.dispose()
    orderDrain.dispose()
    orderStore.dispose()
    drain.dispose()
    store.dispose()
  })
})
