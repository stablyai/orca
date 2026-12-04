import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import {
  migrateSqliteSchema,
  writeFloorAfter,
  type SqliteMigration
} from '../sqlite/sqlite-schema-write-floor'
import { botFailureText, readBotFailure } from '../../shared/bots/bot-failure-copy'
import { mapRuntimeError } from '../runtime/rpc/responses/rpc-response'
import type { BotItemBotActor } from './bot-items-input'
import { BOT_ITEMS_MIGRATIONS } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot', chatId: 'home' }
// A newer build's additive step: a nullable column, a trigger of its own, and a redefinition of a
// trigger this build's open-time DDL also writes.
const NEWER_OWED_TRIGGER = `CREATE TRIGGER trg_active_item_links_event_owed
  AFTER INSERT ON item_events WHEN NEW.mail = 'owed' AND 0 BEGIN SELECT 1; END`
const ADDITIVE: SqliteMigration = {
  raisesWriteFloor: false,
  sql: `ALTER TABLE items ADD COLUMN acts_for_accounts TEXT;
    CREATE TRIGGER trg_items_acts_default AFTER INSERT ON items WHEN NEW.acts_for_accounts IS NULL
    BEGIN UPDATE items SET acts_for_accounts = '[]' WHERE uid = NEW.uid; END;
    DROP TRIGGER trg_active_item_links_event_owed;
    ${NEWER_OWED_TRIGGER};`
}
const NO_OP_STEP: SqliteMigration = { raisesWriteFloor: false, sql: 'SELECT 1' }
const RAISING: SqliteMigration = {
  raisesWriteFloor: true,
  sql: 'ALTER TABLE items RENAME COLUMN close_note TO closing_note'
}
const WORDS =
  'This Orca is older than the one that last changed your items. Update Orca to edit them.'
const english = (_key: string, fallback: string): string => fallback

describe('items write floor', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

  /** A file this build made, holding one item. */
  function itemsFile(): { path: string; uid: string } {
    const dir = mkdtempSync(join(tmpdir(), 'orca-items-floor-'))
    dirs.push(dir)
    const path = join(dir, 'bot-items.sqlite')
    const store = BotItemsStore.open(path)
    const uid = add(store, 'Kept')
    store.dispose()
    return { path, uid }
  }

  /** What a build with `migrations` does to the file on open. */
  function migrateAs(path: string, migrations: readonly SqliteMigration[]): void {
    const db = new SyncDatabase(path)
    try {
      expect(migrateSqliteSchema(db, migrations)).toBe('current')
    } finally {
      db.close()
    }
  }

  function readFile<T>(path: string, read: (db: SyncDatabase) => T): T {
    const db = new SyncDatabase(path)
    try {
      return read(db)
    } finally {
      db.close()
    }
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

  function memoryFileOf(migrations: readonly SqliteMigration[]): SyncDatabase {
    const db = new SyncDatabase(':memory:')
    for (const [step, { sql }] of migrations.entries()) {
      db.exec(sql)
      db.exec(`PRAGMA user_version = ${step + 1}`)
    }
    return db
  }

  it("opens today's file, which has no floor, as before on this build and on older and newer ones", () => {
    for (const [migrations, access] of [
      [BOT_ITEMS_MIGRATIONS, 'current'],
      [BOT_ITEMS_MIGRATIONS.slice(0, 4), 'read-only'],
      [[...BOT_ITEMS_MIGRATIONS, NO_OP_STEP], 'current']
    ] as const) {
      const db = memoryFileOf(BOT_ITEMS_MIGRATIONS)
      expect(migrateSqliteSchema(db, migrations)).toBe(access)
      db.close()
    }
    const newer = memoryFileOf(BOT_ITEMS_MIGRATIONS)
    migrateSqliteSchema(newer, [...BOT_ITEMS_MIGRATIONS, NO_OP_STEP])
    expect(newer.pragma('user_version', { simple: true })).toBe(BOT_ITEMS_MIGRATIONS.length + 1)
    expect(floorOf(newer)).toBe(writeFloorAfter(BOT_ITEMS_MIGRATIONS, BOT_ITEMS_MIGRATIONS.length))
    newer.close()
  })

  it('keeps writing a file one additive step ahead, leaves its schema alone, and its rows round-trip', () => {
    const { path, uid: kept } = itemsFile()
    migrateAs(path, [...BOT_ITEMS_MIGRATIONS, ADDITIVE])

    const store = BotItemsStore.open(path)
    expect(store.readOnly).toBe(false)
    const uid = add(store, 'Written by the older build')
    store.comment(uid, 'from the older build', BOT)
    store.comment(kept, 'on the newer row', BOT)
    store.dispose()

    migrateAs(path, [...BOT_ITEMS_MIGRATIONS, ADDITIVE])
    const rows = readFile(path, (db) => ({
      owedTrigger: db
        .prepare("SELECT sql FROM sqlite_master WHERE name = 'trg_active_item_links_event_owed'")
        .get()?.sql,
      items: db.prepare('SELECT uid, acts_for_accounts AS acts FROM items ORDER BY number').all(),
      version: db.pragma('user_version', { simple: true })
    }))
    expect(rows).toEqual({
      owedTrigger: NEWER_OWED_TRIGGER,
      // The newer build's trigger fired on the older build's insert.
      items: [
        { uid: kept, acts: null },
        { uid, acts: '[]' }
      ],
      version: BOT_ITEMS_MIGRATIONS.length + 1
    })
    const reopened = BotItemsStore.open(path)
    expect(reopened.get(uid)).toMatchObject({ title: 'Written by the older build' })
    expect(reopened.events(uid, 0, 10).map((event) => event.data.text)).toContain(
      'from the older build'
    )
    reopened.dispose()
  })

  it('stays read-only on a file one floor-raising step ahead, and says why in words', () => {
    const { path, uid } = itemsFile()
    migrateAs(path, [...BOT_ITEMS_MIGRATIONS, ADDITIVE, RAISING])
    expect(readFile(path, floorOf)).toBe(BOT_ITEMS_MIGRATIONS.length + 2)

    const store = BotItemsStore.open(path)
    expect(store.readOnly).toBe(true)
    expect(store.get(uid)?.title).toBe('Kept')
    let refusal: unknown
    try {
      store.comment(uid, 'hello', BOT)
    } catch (error) {
      refusal = error
    }
    store.dispose()
    const reply = mapRuntimeError('req', { runtimeId: 'rt' }, refusal)
    expect(reply.error).toMatchObject({ code: 'items_read_only', message: WORDS })
    const data: unknown = reply.error.data
    const failure = readBotFailure(
      typeof data === 'object' && data !== null && 'botFailure' in data
        ? data.botFailure
        : undefined
    )
    expect(failure && botFailureText(failure, english)).toBe(WORDS)
  })

  it('leaves version and floor as they were when a step fails', () => {
    const { path } = itemsFile()
    const failing: SqliteMigration = {
      raisesWriteFloor: true,
      sql: 'ALTER TABLE items ADD COLUMN half_done TEXT; SELECT * FROM no_such_table'
    }
    const db = new SyncDatabase(path)
    expect(() => migrateSqliteSchema(db, [...BOT_ITEMS_MIGRATIONS, ADDITIVE, failing])).toThrow(
      /no_such_table/
    )
    expect({
      version: db.pragma('user_version', { simple: true }),
      floor: floorOf(db),
      halfDone: db
        .prepare("SELECT 1 FROM pragma_table_info('items') WHERE name = 'half_done'")
        .get()
    }).toEqual({
      version: BOT_ITEMS_MIGRATIONS.length + 1,
      floor: writeFloorAfter(BOT_ITEMS_MIGRATIONS, BOT_ITEMS_MIGRATIONS.length),
      halfDone: undefined
    })
    db.close()
  })
})
