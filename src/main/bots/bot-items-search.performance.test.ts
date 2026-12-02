// The search index's contracts that only a scale or a plan shows: the query has to be driven by the FTS5
// table rather than by a scan of every item, and building the index on an older file must stay cheap
// enough to do during an open.
import { afterEach, describe, expect, it, vi } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import type { BotItemBotActor } from './bot-items-input'
import { BOT_ITEMS_MIGRATIONS } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'
import { ensureItemSearchIndex } from './bot-items-search-schema'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot', chatId: 'home' }

describe('item search at scale', () => {
  const stores: BotItemsStore[] = []
  afterEach(() => {
    vi.restoreAllMocks()
    for (const store of stores.splice(0)) {
      store.dispose()
    }
  })

  function open(): BotItemsStore {
    const store = BotItemsStore.open(':memory:')
    stores.push(store)
    return store
  }

  function addItem(store: BotItemsStore, title: string): string {
    return store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title,
        status: 'working',
        links: []
      },
      BOT
    ).uid
  }

  it('drives the search from the FTS5 index, never from a scan of the items', () => {
    const store = open()
    const uid = addItem(store, '资产审核队列')
    store.comment(uid, '审核队列的说明', BOT)

    const prepare = vi.spyOn(SyncDatabase.prototype, 'prepare')
    expect(
      store.search({ botId: BOT.botId, query: '审核队', statuses: ['working'], limit: 20 }).items
    ).toHaveLength(1)
    const sql = String(
      prepare.mock.calls
        .map(([entry]) => entry)
        .findLast((entry) => String(entry).includes('item_search'))
    )
    expect(sql).toContain('item_search MATCH')
    const plan = store['db']
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all('"审核队"', BOT.botId, '["working"]')
      .map((row) => String(row.detail ?? ''))
    expect(plan.some((detail) => detail.startsWith('SCAN item_search VIRTUAL TABLE'))).toBe(true)
    expect(plan.some((detail) => detail.startsWith('SEARCH items USING'))).toBe(true)
    expect(plan).not.toContain('SCAN items')
  })

  it('indexes two thousand comments an older file already held', () => {
    const db = new SyncDatabase(':memory:')
    for (const [step, { sql }] of BOT_ITEMS_MIGRATIONS.entries()) {
      db.exec(sql)
      db.exec(`PRAGMA user_version = ${step + 1}`)
    }
    db.exec('BEGIN')
    db.exec(`INSERT INTO items (uid, number, owner_bot_id, chat_id, source, title, status, version,
        last_event_id, last_activity_at, created_at, updated_at, others_last_event_id, snoozed_until)
      VALUES ('u1', 1, 'bot', 'home', '{"kind":"home"}', '资产审核队列', 'working', 0, 0, 1, 1, 1, 0, NULL)`)
    const insert = db.prepare(
      `INSERT INTO item_events (item_uid, kind, actor, data, action, created_at)
       VALUES ('u1', 'commented', '{"kind":"owner"}', ?, 1, 1)`
    )
    for (let index = 0; index < 2_000; index++) {
      insert.run(
        JSON.stringify({
          text: `第 ${index} 条：审核队列里的一条说明，附上 rpc-model-options.ts 与 PR #${index}`
        })
      )
    }
    db.exec('COMMIT')

    const started = performance.now()
    expect(ensureItemSearchIndex(db)).toBe(true)
    const took = performance.now() - started
    expect(Number(db.prepare('SELECT count(*) AS n FROM item_search').get()?.n)).toBe(2_001)
    // Backfills this size are an open's cost, not a search's: a slow machine still finishes in a moment.
    expect(took).toBeLessThan(3_000)
  })
})
