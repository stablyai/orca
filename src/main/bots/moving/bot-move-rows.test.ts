import { describe, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { migrateBotItems } from '../items/bot-items-schema'
import { exportBotItemRows, importBotItemRows, type BotMoveItemRows } from './bot-move-rows'
import { botMoveNewRowIds } from './bot-move-row-ids'

/** As a move calls it: every row's new id chosen up front, the old bot named. */
function rekeyOf(rows: BotMoveItemRows, ids: Record<string, string>, fallbackChatId: string) {
  return { ids, fallbackChatId, ownerBotId: 'old', newIds: botMoveNewRowIds(rows.items, []) }
}

function itemsDb(): SyncDatabase {
  const db = new SyncDatabase(':memory:')
  migrateBotItems(db)
  return db
}

function addItem(
  db: SyncDatabase,
  item: { uid: string; number: number; owner: string; chat: string; madeBy?: string }
): void {
  const event = (kind: string, actor: Record<string, unknown>, action?: number) =>
    Number(
      db
        .prepare(
          `INSERT INTO item_events (item_uid, kind, actor, data, mail, action, created_at)
           VALUES (?, ?, ?, ?, 'owed', ?, 1)`
        )
        .run(
          item.uid,
          kind,
          JSON.stringify(actor),
          JSON.stringify({ chat: item.chat }),
          action ?? 0
        ).lastInsertRowid
    )
  const first = event('created', { kind: 'bot', botId: item.owner })
  db.prepare('UPDATE item_events SET action = ? WHERE id = ?').run(first, first)
  const second = event('commented', { kind: 'owner' }, first)
  db.prepare(
    `INSERT INTO items (uid, number, owner_bot_id, chat_id, source, made_by, title, status, version,
       last_event_id, last_activity_at, created_at, updated_at, question_event)
     VALUES (?, ?, ?, ?, '{}', ?, 't', 'needs_you', 1, ?, 1, 1, 1, ?)`
  ).run(
    item.uid,
    item.number,
    item.owner,
    item.chat,
    item.madeBy ? JSON.stringify({ botId: item.madeBy, chatId: 'x' }) : null,
    second,
    second
  )
  db.prepare(
    `INSERT INTO item_links (item_uid, kind, ref, added_event) VALUES (?, 'url', 'u', ?)`
  ).run(item.uid, second)
}

describe('moving a bot’s items', () => {
  it('re-keys only the bot’s own ids, renumbers, and keeps event references pointing right', () => {
    const source = itemsDb()
    addItem(source, { uid: 'a', number: 1, owner: 'old', chat: 'home-old', madeBy: 'other-bot' })
    addItem(source, { uid: 'b', number: 2, owner: 'old', chat: 'gone-chat' })
    addItem(source, { uid: 'c', number: 3, owner: 'other-bot', chat: 'z' })
    const rows = exportBotItemRows(source, 'old')
    expect(rows.items.map((item) => item.uid)).toEqual(['a', 'b'])

    const target = itemsDb()
    addItem(target, { uid: 'x', number: 7, owner: 'someone', chat: 'y' })
    const numbers = importBotItemRows(
      target,
      rows,
      rekeyOf(rows, { old: 'new', 'home-old': 'home-new' }, 'home-new')
    )
    expect(numbers).toEqual({ 1: 8, 2: 9 })
    const items = target
      .prepare("SELECT * FROM items WHERE owner_bot_id = 'new' ORDER BY number")
      .all()
    expect(items.map((item) => [item.number, item.chat_id])).toEqual([
      [8, 'home-new'],
      [9, 'home-new']
    ])
    // Fresh uids, so the same rows can land on a computer that still holds them (a move back).
    expect(items.map((item) => item.uid)).not.toContain('a')
    importBotItemRows(target, rows, rekeyOf(rows, { old: 'new' }, 'home-new'))
    expect(
      target.prepare("SELECT COUNT(*) AS n FROM items WHERE owner_bot_id = 'new'").get()?.n
    ).toBe(4)
    // Made by another bot: that bot stays named.
    expect(JSON.parse(String(items[0].made_by)).botId).toBe('other-bot')
    for (const item of items) {
      const question = target
        .prepare('SELECT * FROM item_events WHERE id = ?')
        .get(Number(item.question_event))
      expect(question?.item_uid).toBe(item.uid)
      expect(question?.kind).toBe('commented')
      expect(question?.mail).toBeNull()
      const created = target
        .prepare("SELECT * FROM item_events WHERE item_uid = ? AND kind = 'created'")
        .get(String(item.uid))
      expect(JSON.parse(String(created?.actor)).botId).toBe('new')
      expect(question?.action).toBe(created?.id)
      const link = target
        .prepare('SELECT * FROM item_links WHERE item_uid = ?')
        .get(String(item.uid))
      expect(link?.added_event).toBe(item.question_event)
    }
    expect(
      target.prepare("SELECT owner_bot_id FROM items WHERE uid = 'x'").get()?.owner_bot_id
    ).toBe('someone')
  })

  it('writes nothing when any row fails', () => {
    const source = itemsDb()
    addItem(source, { uid: 'a', number: 1, owner: 'old', chat: 'h' })
    addItem(source, { uid: 'b', number: 2, owner: 'old', chat: 'h' })
    const target = itemsDb()
    addItem(target, { uid: 'x', number: 1, owner: 'someone', chat: 'y' })
    const before = target.prepare('SELECT COUNT(*) AS n FROM item_events').get()?.n
    const rows = exportBotItemRows(source, 'old')
    // The last item names a column this computer doesn't have: every row before it goes too.
    rows.items[1] = { ...rows.items[1], from_a_newer_orca: 1 }
    expect(() => importBotItemRows(target, rows, rekeyOf(rows, { old: 'new' }, 'h'))).toThrow(
      'bot-move-rows-schema'
    )
    expect(
      target.prepare("SELECT COUNT(*) AS n FROM items WHERE owner_bot_id = 'new'").get()?.n
    ).toBe(0)
    expect(target.prepare('SELECT COUNT(*) AS n FROM item_events').get()?.n).toBe(before)
  })

  it('refuses rows that aren’t the moving bot’s own', () => {
    const source = itemsDb()
    addItem(source, { uid: 'a', number: 1, owner: 'old', chat: 'h' })
    const rows = exportBotItemRows(source, 'old')
    const target = itemsDb()
    const rekey = rekeyOf(rows, { old: 'new' }, 'h')
    expect(() =>
      importBotItemRows(
        target,
        { ...rows, items: [{ ...rows.items[0], owner_bot_id: 'someone' }] },
        rekey
      )
    ).toThrow('bot-move-rows-scope')
    expect(() =>
      importBotItemRows(target, { ...rows, events: [{ ...rows.events[0], item_uid: 'x' }] }, rekey)
    ).toThrow('bot-move-rows-scope')
    expect(target.prepare('SELECT COUNT(*) AS n FROM items').get()?.n).toBe(0)
    // A row without a recorded new id would land where undo can't take it back.
    expect(() => importBotItemRows(target, rows, { ...rekey, newIds: {} })).toThrow(
      'bot-move-rows-ids'
    )
    expect(() => importBotItemRows(target, rows, { ...rekey, ids: {} })).toThrow(
      'bot-move-rows-ids'
    )
    expect(importBotItemRows(target, rows, rekey)).toEqual({ 1: 1 })
    // The same import again, without its drop, collides with the rows it wrote.
    expect(() => importBotItemRows(target, rows, rekey)).toThrow('bot-move-rows-conflict')
    // Another constraint (here NOT NULL) is not a repeat and keeps its own error.
    expect(() =>
      importBotItemRows(
        target,
        { ...rows, items: [{ ...rows.items[0], title: null }] },
        { ...rekey, newIds: { ...rekey.newIds, a: 'another-uid' } }
      )
    ).toThrow(/NOT NULL/)
  })

  it('points a reassigned item at its own reassign event', () => {
    const source = itemsDb()
    addItem(source, { uid: 'a', number: 1, owner: 'old', chat: 'h' })
    source.prepare('UPDATE items SET reassign_event = question_event').run()
    const rows = exportBotItemRows(source, 'old')
    const target = itemsDb()
    // Event ids here collide with the source's: an unmapped reference would name another item's.
    addItem(target, { uid: 'x', number: 1, owner: 'someone', chat: 'y' })
    importBotItemRows(target, rows, rekeyOf(rows, { old: 'new' }, 'h'))
    const moved = target.prepare("SELECT * FROM items WHERE owner_bot_id = 'new'").get()
    expect(moved?.reassign_event).toBe(moved?.question_event)
    expect(
      target
        .prepare('SELECT item_uid FROM item_events WHERE id = ?')
        .get(Number(moved?.reassign_event))?.item_uid
    ).toBe(moved?.uid)
  })
})
