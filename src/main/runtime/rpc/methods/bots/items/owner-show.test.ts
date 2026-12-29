import { afterEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { BOT_ITEM_MAIL_ID_PREFIX } from '#shared/bots/items/bot-item-note-runs'
import type { Bot } from '#shared/bot-types'
import { SHARE_BY_BOT } from '#shared/bots/sharing/bot-share-rpc-methods'
import {
  botItemRefreshCursor,
  BotItemShowEventsReadSchema,
  BotItemShowReadSchema
} from '#shared/bots/items/bot-item-schema'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import type { BotItemBotActor } from '../../../../../bots/items/bot-items-input'
import { BotItemsHost } from '../../../../../bots/items/bot-items-runtime'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import { makeTestBot } from '../../../../../bots/core/bot.test-fixture'
import { SLOW_RPC_THRESHOLD_MS } from '../../../../../observability/slow-rpc-trace'
import { setActiveSink } from '../../../../../observability/tracer'
import { defineMethod, type RpcContext, type RpcResponse } from '../../../core'
import { RpcDispatcher } from '../../../dispatcher'
import { BOT_ITEMS_OWNER_METHODS } from './owner-methods'
import { noClientBrowserPages } from '../../../testing/no-client-browser-pages.test-fixtures'

const AGENT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' }
const BOT: Bot = makeTestBot({ id: 'bot-1' })

const stores: BotItemsStore[] = []
afterEach(() => {
  stores.splice(0).forEach((store) => store.dispose())
  setActiveSink(null)
  vi.restoreAllMocks()
})

function openStore(): BotItemsStore {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  return store
}

function seedItem(store: BotItemsStore, comments = 3): { uid: string; number: number } {
  const { uid } = store.add(
    {
      ownerBotId: 'bot-1',
      chatId: 'chat-1',
      source: { kind: 'home', title: null },
      title: 'Heavy item',
      status: 'working',
      links: [{ kind: 'dispatch', ref: 'ctx_1' }]
    },
    AGENT
  )
  for (let i = 0; i < comments; i++) {
    store.comment(uid, `Update ${i}`, AGENT)
  }
  return { uid, number: store.get(uid)!.number }
}

function makeHost(store: BotItemsStore): BotItemsHost {
  return new BotItemsHost({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host exercises ownerShow and link join only.
    workRuntime: {
      parts: { orchestration: { getOrchestrationDb: () => null } }
    } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host wraps the in-memory store directly.
    db: { items: () => store as never, dispose: async () => {} },
    bots: () => [BOT],
    githubCache: () => ({ pr: {}, issue: {} }),
    automations: () => [],
    chatTitle: () => 'Home Chat',
    chatExists: () => true,
    chatRoot: (id) => id,
    threadChats: () => [],
    automationRunChat: () => false,
    notify: () => {},
    sendMail: async () => true
  })
}

async function callOwnerShow(
  host: BotItemsHost,
  rawParams: Record<string, unknown>,
  openedDb?: OrchestrationDb,
  orchestrationDbPath = () => 'unused.db'
) {
  const method = BOT_ITEMS_OWNER_METHODS.find((entry) => entry.name === 'bots.items.owner.show')!
  const params = method.params.parse(rawParams)
  const context = {
    runtime: {
      parts: {
        bots: {
          botItems: host,
          records: { assertEnabled: () => {}, list: () => [BOT] }
        },
        orchestration: { openedDb, orchestrationDbPath }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these context fields.
  return await method.handler(params, context as unknown as RpcContext)
}

it('delivers an owner comment written as the last empty mail pass finishes', async () => {
  const store = openStore()
  const { uid } = seedItem(store, 0)
  const host = makeHost(store)
  const items = host.store(false)
  const pass = host.sendOwedMail()

  const item = await items.get(uid)
  await items.ownerComment(item!.uid, 'Go ahead', { kind: 'owner' })
  expect(store.owedMail(0).mails).toHaveLength(1)
  await Promise.all([pass, host.sendOwedMail()])
  expect(store.owedMail(0).mails).toEqual([])
})

describe('bots.items.owner.show', () => {
  it('reads unanswered mail from the injected database even with a configured file', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const store = openStore()
      const { uid } = seedItem(store)
      store.ownerComment(uid, 'Still there?', { kind: 'owner' })
      const eventId = `e${store.get(uid)!.lastEventId}`
      db.db
        .prepare(`INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, priority, read, created_at)
        VALUES (?, 'run_legacy_local', 'owner', 'orca_session_id:chat-1', 'note', 'body', 'status', 'normal', 1, '2026-12-27T00:00:00Z')`)
        .run(BOT_ITEM_MAIL_ID_PREFIX + eventId)
      const params = { item: uid, botId: 'bot-1' }
      const result = await callOwnerShow(makeHost(store), params, db)
      expect(result).toMatchObject({
        item: { commentMail: { eventId, sessionId: 'chat-1', read: true } }
      })
    } finally {
      db.close()
    }
  })

  it('returns detail when optional mail acquisition throws', async () => {
    const store = openStore()
    const { uid } = seedItem(store)
    store.ownerComment(uid, 'Still there?', { kind: 'owner' })
    const params = { item: uid, botId: 'bot-1' }
    const result = await callOwnerShow(makeHost(store), params, undefined, () => {
      throw new Error('closed')
    })
    expect(result).toMatchObject({ item: { uid } })
  })

  it('runs ownerShowRows in one transaction, skips redundant recent query on newest page, and enforces owner scope', () => {
    const store = openStore()
    const { uid } = seedItem(store, 4)
    const viewSpy = vi.spyOn(store['reads'], 'viewRows')
    const beforeSpy = vi.spyOn(store['tables'], 'eventsBefore')
    type StoreDb = {
      exec: (sql: string) => void
      prepare: (sql: string) => { all: (...a: unknown[]) => unknown[] }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: inspecting private SyncDatabase exec calls for single-tx invariant.
    const { db } = store as unknown as { db: StoreDb }
    const execSpy = vi.spyOn(db, 'exec')

    const prepare = vi.spyOn(db, 'prepare')
    const query = {
      ref: uid,
      botId: 'bot-1',
      newest: true,
      before: 0,
      after: 0,
      limit: 50,
      recentLimit: 10,
      viewer: 'owner',
      eventsOnly: false
    }
    const full = store.ownerShowRows(query)
    expect(execSpy.mock.calls.map(([sql]) => sql)).toEqual(['BEGIN', 'ROLLBACK'])
    expect(viewSpy).toHaveBeenCalledTimes(1)
    expect(beforeSpy).toHaveBeenCalledTimes(1)
    expect(full.rows?.items).toHaveLength(1)
    expect(full.recent.map((e) => e.id)).toEqual(full.events.slice(-10).map((e) => e.id))

    const history = 'SELECT * FROM item_events WHERE item_uid = ? ORDER BY id'
    expect(prepare.mock.calls.flat()).toContain(history)
    expect(db.prepare('SELECT 1 FROM item_waiting_asks WHERE item_uid = ?').all(uid)).toHaveLength(
      1
    )
    prepare.mockClear()
    store.ownerShowRows(query)
    expect(prepare.mock.calls.flat()).not.toContain(history)
    viewSpy.mockClear()
    beforeSpy.mockClear()
    const eventsOnly = store.ownerShowRows({
      ...query,
      before: full.events.at(-1)!.id,
      limit: 2,
      eventsOnly: true
    })
    expect(eventsOnly.rows).toBeNull()
    expect(eventsOnly.recent).toEqual([])
    expect(viewSpy).not.toHaveBeenCalled()
    expect(beforeSpy).toHaveBeenCalledTimes(1)

    expect(() => store.ownerShowRows({ ...query, botId: 'other-bot', eventsOnly: true })).toThrow(
      /No item/
    )
    expect(() => store.ownerShowRows({ ...query, ref: 'missing-uid' })).toThrow(/was never made/)

    const queries = prepare.mock.calls
      .flat()
      .filter((sql) => sql.includes('FROM item_events') && sql.includes('ORDER BY id DESC LIMIT'))
    const plans = queries.map((sql) =>
      db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array(sql.split('?').length - 1).fill(1))
    )
    expect(plans).toHaveLength(2)
    expect(JSON.stringify(plans[0])).toContain('idx_item_events_item')
    expect(JSON.stringify(plans[1])).toMatch(/idx_item_events_item.*id</)
  })

  it('skips readLinkedWorkers and item projection on eventsOnly: true while preserving legacy response shape', async () => {
    const store = openStore()
    const { uid } = seedItem(store, 3)
    const host = makeHost(store)
    const joinSpy = vi.spyOn(host.join, 'readLinkedWorkers').mockResolvedValue(new Map())

    const full = await callOwnerShow(host, { botId: 'bot-1', item: uid, newest: true })
    expect(joinSpy).toHaveBeenCalledWith(['ctx_1'], expect.objectContaining({ ownerDetail: true }))
    expect('item' in full && full.item.uid).toBe(uid)
    expect('workersTimedOut' in full).toBe(false)

    joinSpy.mockClear()
    const fast = await callOwnerShow(host, {
      botId: 'bot-1',
      item: uid,
      newest: true,
      before: full.events.at(-1)!.id,
      eventsOnly: true
    })
    expect(joinSpy).not.toHaveBeenCalled()
    expect('item' in fast).toBe(false)
    expect(fast.events.length).toBeGreaterThan(0)
  })

  it('refreshes the item only when continuation events pass its snapshot', async () => {
    const store = openStore()
    const { uid } = seedItem(store, 8)
    const host = makeHost(store)
    vi.spyOn(host.join, 'readLinkedWorkers').mockResolvedValue(new Map())
    const params = { botId: 'bot-1', item: uid, after: 'e7' }
    const { item, events } = BotItemShowReadSchema.parse(await callOwnerShow(host, params))
    expect(item.lastEventId).toBe('e9')
    expect(botItemRefreshCursor(item, events.slice(0, 1))).toBeNull()
    expect(botItemRefreshCursor(item, events)).toBeNull()

    store.comment(uid, 'During paging', AGENT)
    const continuation = await callOwnerShow(host, { ...params, after: 'e8', eventsOnly: true })
    const after = botItemRefreshCursor(item, continuation.events)
    expect(after).toBe('e10')
    store.comment(uid, 'During refresh', AGENT)
    const fresh = BotItemShowReadSchema.parse(await callOwnerShow(host, { ...params, after }))
    expect(fresh.item.lastEventId).toBe('e11')
    expect(fresh.events.map((event) => event.id)).toEqual(['e11'])
  })

  it('parses both eventsOnly and legacy show replies with BotItemShowEventsReadSchema', () => {
    const event = {
      id: 'e1',
      kind: 'commented',
      actor: { kind: 'owner' },
      data: { text: 'hi' },
      at: 10
    }
    const fast = BotItemShowEventsReadSchema.parse({ events: [event], earlierCursor: 'e1' })
    expect(fast.item).toBeUndefined()
    expect(fast.events).toHaveLength(1)
    expect(fast.earlierCursor).toBe('e1')

    const legacy = BotItemShowEventsReadSchema.parse({
      item: makeTestBotItem(1),
      events: [event],
      nextCursor: 'e1'
    })
    expect(legacy.item?.number).toBe(1)
    expect(legacy.nextCursor).toBe('e1')
  })

  it('sets workersTimedOut only when ownerDetail worker join expires', async () => {
    const store = openStore()
    const { uid } = seedItem(store, 2)
    const host = makeHost(store)
    vi.spyOn(host.join, 'readLinkedWorkers').mockImplementationOnce(async (_refs, options) => {
      options?.onDeadlineExpired?.()
      return new Map()
    })

    const timedOut = BotItemShowReadSchema.parse(
      await callOwnerShow(host, { botId: 'bot-1', item: uid, newest: true })
    )
    expect(timedOut.workersTimedOut).toBe(true)
    expect(timedOut.item.uid).toBe(uid)
    expect(timedOut.events).toHaveLength(3)
    expect(timedOut.item.links[0]).toMatchObject({
      kind: 'dispatch',
      ref: 'ctx_1',
      state: 'unknown'
    })
  })

  it('traces slow unary calls in RpcDispatcher.dispatchStreamingObjects with scope remote-server', async () => {
    const spans: unknown[] = []
    setActiveSink({ push: (record) => spans.push(record), flush: () => {}, close: () => {} })
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)

    const slowMethod = defineMethod({
      name: 'bots.items.owner.show',
      permission: 'workspace',
      share: SHARE_BY_BOT,
      callers: { phone: 'refused', teammate: 'refused' },
      params: z.object({}),
      handler: async () => {
        now += SLOW_RPC_THRESHOLD_MS + 100
        return { ok: true }
      }
    })
    const dispatcher = new RpcDispatcher({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime fake for unary dispatch trace test.
      runtime: {
        parts: {
          host: {
            getRuntimeId: () => 'rt-1'
          },
          browser: noClientBrowserPages
        }
      } as never,
      methods: [slowMethod]
    })
    const replies: RpcResponse[] = []
    await dispatcher.dispatchStreamingObjects(
      { id: 'req-1', authToken: 'test', method: 'bots.items.owner.show', params: {} },
      (response) => replies.push(response)
    )
    expect(replies).toHaveLength(1)
    expect(replies[0]?.ok).toBe(true)
    expect(spans).toHaveLength(1)
    expect(spans[0]).toMatchObject({
      name: 'runtime.rpc.slow',
      kind: 'server',
      attributes: {
        'rpc.scope': 'remote-server',
        'rpc.method': 'bots.items.owner.show',
        'rpc.outcome': 'ok'
      }
    })
  })
})
