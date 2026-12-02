import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { migrateSqliteSchema, type SqliteMigration } from '../sqlite/sqlite-schema-write-floor'
import { botFailureText, readBotFailure } from '../../shared/bots/bot-failure-copy'
import { mapRuntimeError } from '../runtime/rpc/responses/rpc-response'
import type { BotItemBotActor } from './bot-items-input'
import { BOT_ITEMS_MIGRATIONS, migrateBotItems } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot', chatId: 'home' }
const ADDITIVE: SqliteMigration = {
  raisesWriteFloor: false,
  sql: 'ALTER TABLE items ADD COLUMN acts_for_accounts TEXT'
}
const RAISING: SqliteMigration = {
  raisesWriteFloor: true,
  sql: 'ALTER TABLE items RENAME COLUMN close_note TO closing_note'
}
const english = (_key: string, fallback: string): string => fallback

describe('items write floor', () => {
  const dbs: SyncDatabase[] = []
  afterEach(() => dbs.splice(0).forEach((db) => db.close()))

  function fileOf(migrations: readonly SqliteMigration[]): SyncDatabase {
    const db = new SyncDatabase(':memory:')
    dbs.push(db)
    for (const [step, { sql }] of migrations.entries()) {
      db.exec(sql)
      db.exec(`PRAGMA user_version = ${step + 1}`)
    }
    return db
  }

  function storeOn(db: SyncDatabase): BotItemsStore {
    return new BotItemsStore(db, migrateBotItems(db) === 'read-only')
  }

  function add(store: BotItemsStore, title: string): string {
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

  function floorOf(db: SyncDatabase): unknown {
    return db.prepare("SELECT value FROM schema_meta WHERE key = 'write_floor'").get()?.value
  }

  it("opens today's file, which has no floor, as before on this build and on older and newer ones", () => {
    const today = fileOf(BOT_ITEMS_MIGRATIONS)
    expect(migrateBotItems(today)).toBe('current')

    const older = fileOf(BOT_ITEMS_MIGRATIONS)
    expect(migrateSqliteSchema(older, BOT_ITEMS_MIGRATIONS.slice(0, 3))).toBe('read-only')

    const newer = fileOf(BOT_ITEMS_MIGRATIONS)
    expect(migrateSqliteSchema(newer, [...BOT_ITEMS_MIGRATIONS, ADDITIVE])).toBe('current')
    expect(newer.pragma('user_version', { simple: true })).toBe(5)
    expect(floorOf(newer)).toBe(4)
  })

  it('keeps writing a file one additive step ahead, and its rows round-trip to the newer build', () => {
    const db = new SyncDatabase(':memory:')
    dbs.push(db)
    const before = storeOn(db)
    const kept = add(before, 'Written before the newer build')
    expect(migrateSqliteSchema(db, [...BOT_ITEMS_MIGRATIONS, ADDITIVE])).toBe('current')
    db.exec(`UPDATE items SET acts_for_accounts = '["acct"]' WHERE uid = '${kept}'`)

    expect(migrateBotItems(db)).toBe('newer')
    const store = new BotItemsStore(db, false)
    const uid = add(store, 'Written by the older build')
    store.comment(uid, 'from the older build', BOT)
    store.comment(kept, 'on the newer row', BOT)

    expect(migrateSqliteSchema(db, [...BOT_ITEMS_MIGRATIONS, ADDITIVE])).toBe('current')
    expect(store.get(uid)).toMatchObject({ title: 'Written by the older build', status: 'working' })
    expect(store.events(uid, 0, 10).map((event) => event.data.text)).toContain(
      'from the older build'
    )
    expect(
      db.prepare('SELECT uid, acts_for_accounts AS acts FROM items ORDER BY number').all()
    ).toEqual([
      { uid: kept, acts: '["acct"]' },
      { uid, acts: null }
    ])
    expect(db.pragma('user_version', { simple: true })).toBe(5)
  })

  it('stays read-only on a file one floor-raising step ahead, and says why in words', () => {
    const db = new SyncDatabase(':memory:')
    dbs.push(db)
    const uid = add(storeOn(db), 'Kept')
    expect(migrateSqliteSchema(db, [...BOT_ITEMS_MIGRATIONS, ADDITIVE, RAISING])).toBe('current')
    expect(floorOf(db)).toBe(6)

    expect(migrateBotItems(db)).toBe('read-only')
    expect(migrateSqliteSchema(db, [...BOT_ITEMS_MIGRATIONS, ADDITIVE])).toBe('read-only')
    const store = new BotItemsStore(db, true)
    expect(store.get(uid)?.title).toBe('Kept')

    let refusal: unknown
    try {
      store.comment(uid, 'hello', BOT)
    } catch (error) {
      refusal = error
    }
    const reply = mapRuntimeError('req', { runtimeId: 'rt' }, refusal)
    const words =
      'This Orca is older than the one that last changed your items. Update Orca to edit them.'
    expect(reply.error).toMatchObject({ code: 'items_read_only', message: words })
    const data: unknown = reply.error.data
    const failure = readBotFailure(
      typeof data === 'object' && data !== null && 'botFailure' in data
        ? data.botFailure
        : undefined
    )
    expect(failure && botFailureText(failure, english)).toBe(words)
  })
})
