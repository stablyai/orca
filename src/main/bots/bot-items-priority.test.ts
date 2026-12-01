import { expect, it } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { BotItemSchema } from '../../shared/bots/bot-item-schema'
import { makeTestBotItem } from '../../shared/bots/bot-item.test-fixture'
import { BOT_ITEM_STATUSES, type BotItemPriority } from '../../shared/bots/bot-items'
import { BOT_ITEMS_MIGRATIONS, migrateBotItems } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'

it('migrates existing items to normal, records edits and pages by priority, status and age', () => {
  const db = new SyncDatabase(':memory:')
  const previousMigrations = BOT_ITEMS_MIGRATIONS.slice(0, -1)
  for (const sql of previousMigrations) {
    db.exec(sql)
  }
  db.exec(`PRAGMA user_version = ${previousMigrations.length}`)
  db.exec(`
    INSERT INTO items (uid, number, owner_bot_id, chat_id, source, title, status,
      version, last_event_id, last_activity_at, created_at, updated_at)
    VALUES ('old', 1, 'bot', 'home', '{"kind":"home"}', 'Existing item', 'working', 1, 0, 100, 100, 100)
  `)
  expect(migrateBotItems(db)).toBe(true)
  const store = new BotItemsStore(db, false)
  const actor = { kind: 'bot', botId: 'bot', chatId: 'home' } as const
  const add = (title: string, priority: BotItemPriority, now: number) =>
    store.add(
      {
        ownerBotId: 'bot',
        chatId: 'home',
        source: { kind: 'home', title: null },
        title,
        priority,
        status: 'working',
        links: []
      },
      actor,
      now
    ).uid

  try {
    expect(store.get('old')?.priority).toBe('normal')
    expect(BotItemSchema.parse(makeTestBotItem(1)).priority).toBe('normal')
    const urgent = add('Urgent item', 'urgent', 5)
    const waiting = add('Owner question', 'low', 20)
    store.set(
      waiting,
      { priority: 'high', status: 'needs_you', comment: 'Review this?' },
      actor,
      30
    )
    const high = add('High item', 'high', 40)
    expect(store.events(waiting, 0, 10)).toContainEqual(
      expect.objectContaining({
        kind: 'edited',
        data: { fields: { priority: { from: 'low', to: 'high' } } }
      })
    )

    const query = { botId: 'bot', statuses: BOT_ITEM_STATUSES, limit: 2, byPriority: true }
    const first = store.list(query).items
    expect(first.map((item) => item.uid)).toEqual([urgent, waiting])
    const last = first[1]!
    const second = store.list({
      ...query,
      cursor: {
        priority: last.priority,
        status: last.status,
        at: last.lastActivityAt,
        number: last.number
      }
    }).items
    expect(second.map((item) => item.uid)).toEqual([high, 'old'])
    expect(store.list({ ...query, priority: 'high' }).items.map((item) => item.uid)).toEqual([
      waiting,
      high
    ])
  } finally {
    store.dispose()
  }
})
