import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import {
  migrateSqliteSchema,
  writeFloorAfter,
  type SqliteMigration
} from '../sqlite/sqlite-schema-write-floor'
import { botFailureText, readBotFailure } from '../../shared/bots/bot-failure-copy'
import { mapRuntimeError } from '../runtime/rpc/responses/rpc-response'
import type { BotItemBotActor } from './bot-items-input'
import { BOT_ITEMS_NUMBER_SEQ_STEP } from './bot-items-delete'
import { BOT_ITEMS_MIGRATIONS } from './bot-items-schema'
import {
  BOT_ITEMS_NEEDS_YOU_ACCOUNTS_INDEX_STEP,
  BOT_ITEMS_PR_WATCH_STEP,
  BOT_ITEMS_REASSIGN_STEP,
  SHARING_PREVIEW_CATCHUP_STEP
} from './bot-items-accounts-column'
import { BotItemsStore } from './bot-items-store'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot', chatId: 'home' }
const NO_OP_STEP: SqliteMigration = { raisesWriteFloor: false, sql: 'SELECT 1' }
// A newer build's additive step: a nullable column, a trigger of its own, and a redefinition of a
// trigger this build's open-time DDL also writes.
const NEWER_OWED_TRIGGER = `CREATE TRIGGER trg_active_item_links_event_owed
  AFTER INSERT ON item_events WHEN NEW.mail = 'owed' AND 0 BEGIN SELECT 1; END`
const ADDITIVE: SqliteMigration = {
  raisesWriteFloor: false,
  sql: `ALTER TABLE items ADD COLUMN future_note TEXT;
    CREATE TRIGGER trg_items_future_default AFTER INSERT ON items WHEN NEW.future_note IS NULL
    BEGIN UPDATE items SET future_note = '[]' WHERE uid = NEW.uid; END;
    DROP TRIGGER trg_active_item_links_event_owed;
    ${NEWER_OWED_TRIGGER};`
}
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

  /** v1.4.287's open, copied from the tag: `migrateBotItems` (bot-items-schema.ts) gates writes on
   *  `user_version <= 4`, and `addItem` (bot-items-edits.ts) names its insert columns. Its open-time
   *  index DDL is left out: it only indexes columns steps 1-4 made. */
  function openAsV1_4_287(db: SyncDatabase): boolean {
    const version = Number(db.pragma('user_version', { simple: true }) ?? 0)
    if (version > 4) {
      return false
    }
    db.prepare(
      `INSERT INTO items (uid, number, owner_bot_id, chat_id, source, made_by, title, description,
         done_means, status, version, last_event_id, last_activity_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`
    ).run(
      'older-row',
      99,
      'bot',
      'home',
      '{"kind":"home","title":null}',
      null,
      'Older',
      null,
      null,
      'working',
      1,
      1,
      1
    )
    return true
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
      [BOT_ITEMS_MIGRATIONS.slice(0, -1), 'read-only'],
      [[...BOT_ITEMS_MIGRATIONS, NO_OP_STEP], 'current']
    ] as const) {
      const db = memoryFileOf(BOT_ITEMS_MIGRATIONS)
      expect(migrateSqliteSchema(db, migrations)).toBe(access)
      db.close()
    }
    const newer = memoryFileOf(BOT_ITEMS_MIGRATIONS)
    migrateSqliteSchema(newer, [...BOT_ITEMS_MIGRATIONS, NO_OP_STEP])
    expect(newer.pragma('user_version', { simple: true })).toBe(BOT_ITEMS_MIGRATIONS.length + 1)
    expect(floorOf(newer)).toBe(BOT_ITEMS_MIGRATIONS.length)
    expect(floorOf(newer)).toBe(writeFloorAfter(BOT_ITEMS_MIGRATIONS, BOT_ITEMS_MIGRATIONS.length))
    newer.close()
  })

  it('lets 5-step (#56247), 6-step (#56615), and 7-step (#57091) builds keep writing a v8 file while keeping pre-v9 builds read-only on v9', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-items-v8-floor-'))
    dirs.push(dir)
    const v8Path = join(dir, 'v8.sqlite')
    migrateAs(v8Path, BOT_ITEMS_MIGRATIONS.slice(0, 8))
    expect(readFile(v8Path, floorOf)).toBe(5)
    // A 4-step build (pre-#56247) is below floor 5 and stays read-only.
    expect(
      readFile(v8Path, (db) => migrateSqliteSchema(db, BOT_ITEMS_MIGRATIONS.slice(0, 4)))
    ).toBe('read-only')
    // Main #56247 (5 steps), #56615 (6 steps), and #57091 (7 steps) are at or above floor 5 on a v8 file.
    expect(
      readFile(v8Path, (db) => migrateSqliteSchema(db, BOT_ITEMS_MIGRATIONS.slice(0, 5)))
    ).toBe('newer')
    expect(
      readFile(v8Path, (db) => migrateSqliteSchema(db, BOT_ITEMS_MIGRATIONS.slice(0, 6)))
    ).toBe('newer')
    expect(
      readFile(v8Path, (db) => migrateSqliteSchema(db, BOT_ITEMS_MIGRATIONS.slice(0, 7)))
    ).toBe('newer')

    // Step 9 (item_number_seq) raises write_floor to 9 so pre-v9 builds open read-only.
    const { path } = itemsFile()
    expect(readFile(path, floorOf)).toBe(BOT_ITEMS_MIGRATIONS.length)
    expect(readFile(path, (db) => migrateSqliteSchema(db, BOT_ITEMS_MIGRATIONS.slice(0, 8)))).toBe(
      'read-only'
    )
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
      items: db.prepare('SELECT uid, future_note AS note FROM items ORDER BY number').all(),
      version: db.pragma('user_version', { simple: true })
    }))
    expect(rows).toEqual({
      owedTrigger: NEWER_OWED_TRIGGER,
      // The newer build's trigger fired on the older build's insert.
      items: [
        { uid: kept, note: null },
        { uid, note: '[]' }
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

  it("upgrades a v1.4.287 file with older rows reading as the owner's, and blocks v1.4.287 from writing a v6 file", () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-items-floor-'))
    dirs.push(dir)
    const path = join(dir, 'bot-items.sqlite')
    readFile(path, (db) => {
      for (const [step, { sql }] of BOT_ITEMS_MIGRATIONS.slice(0, 4).entries()) {
        db.exec(sql)
        db.exec(`PRAGMA user_version = ${step + 1}`)
      }
      expect(openAsV1_4_287(db)).toBe(true)
    })
    const store = BotItemsStore.open(path)
    expect(store.readOnly).toBe(false)
    expect(store.get('older-row')).toMatchObject({ title: 'Older', actsForAccounts: null })
    store.dispose()
    readFile(path, (db) => expect(openAsV1_4_287(db)).toBe(false))
  })

  it("upgrades a preview's version-5 file to v7 with reassign columns, bot_pr_watches, and acts_for_accounts", () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-items-floor-'))
    dirs.push(dir)
    const path = join(dir, 'bot-items.sqlite')
    // The preview ran the four steps, then added the accounts column as step 5, recording no floor.
    readFile(path, (db) => {
      for (const [step, { sql }] of BOT_ITEMS_MIGRATIONS.slice(0, 4).entries()) {
        db.exec(sql)
        db.exec(`PRAGMA user_version = ${step + 1}`)
      }
      db.exec('ALTER TABLE items ADD COLUMN acts_for_accounts TEXT')
      db.exec('PRAGMA user_version = 5')
    })

    const store = BotItemsStore.open(path)
    expect(store.readOnly).toBe(false)
    const kim = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'For Kim',
        status: 'working',
        links: [],
        actsForAccounts: ['acct-kim']
      },
      BOT
    ).uid
    store.dispose()

    readFile(path, (db) => {
      expect(db.pragma('user_version', { simple: true })).toBe(BOT_ITEMS_MIGRATIONS.length)
      expect(floorOf(db)).toBe(BOT_ITEMS_MIGRATIONS.length)
      expect(
        db
          .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_pr_watches'")
          .get()
      ).toBeTruthy()
    })
    const reopened = BotItemsStore.open(path)
    expect(reopened.get(kim)).toMatchObject({
      actsForAccounts: ['acct-kim'],
      assigneeKind: null,
      reassignEvent: null
    })
    reopened.dispose()
  })

  it('upgrades a prior sharing-numbered v6 file (missing bot_pr_watches) cleanly with no write lock', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-items-floor-'))
    dirs.push(dir)
    const path = join(dir, 'bot-items.sqlite')
    // Prior sharing build (#56681): steps 1..4 + reserved step 5 + reassign at step 6 + acts_for_accounts, no bot_pr_watches.
    readFile(path, (db) => {
      const priorSharingSteps: readonly SqliteMigration[] = [
        ...BOT_ITEMS_MIGRATIONS.slice(0, 4),
        { raisesWriteFloor: true, sql: 'SELECT 1' },
        { ...BOT_ITEMS_REASSIGN_STEP, raisesWriteFloor: false }
      ]
      expect(migrateSqliteSchema(db, priorSharingSteps)).toBe('current')
      db.exec('ALTER TABLE items ADD COLUMN acts_for_accounts TEXT')
    })

    const store = BotItemsStore.open(path)
    expect(store.readOnly).toBe(false)
    const uid = add(store, 'From prior sharing v6')
    store.dispose()

    readFile(path, (db) => {
      expect(db.pragma('user_version', { simple: true })).toBe(BOT_ITEMS_MIGRATIONS.length)
      expect(floorOf(db)).toBe(BOT_ITEMS_MIGRATIONS.length)
      expect(
        db
          .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_pr_watches'")
          .get()
      ).toBeTruthy()
      expect(
        db.prepare("SELECT 1 FROM pragma_table_info('items') WHERE name = 'assignee_kind'").get()
      ).toBeTruthy()
      expect(
        db
          .prepare("SELECT 1 FROM pragma_table_info('items') WHERE name = 'acts_for_accounts'")
          .get()
      ).toBeTruthy()
    })
    const reopened = BotItemsStore.open(path)
    expect(reopened.get(uid)).toMatchObject({
      title: 'From prior sharing v6',
      actsForAccounts: null,
      assigneeKind: null
    })
    reopened.dispose()
  })

  it("upgrades main's newest v6 file (#56615) cleanly without duplicating tables/columns or locking out main", () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-items-floor-'))
    dirs.push(dir)
    const path = join(dir, 'bot-items.sqlite')
    // Main (#56615): steps 1..6 (reassign at step 5, bot_pr_watches at step 6), no acts_for_accounts.
    readFile(path, (db) => {
      expect(migrateSqliteSchema(db, BOT_ITEMS_MIGRATIONS.slice(0, 6))).toBe('current')
    })

    const store = BotItemsStore.open(path)
    expect(store.readOnly).toBe(false)
    const uid = add(store, 'From main v6')
    store.dispose()

    readFile(path, (db) => {
      expect(db.pragma('user_version', { simple: true })).toBe(BOT_ITEMS_MIGRATIONS.length)
      expect(floorOf(db)).toBe(BOT_ITEMS_MIGRATIONS.length)
      expect(
        db
          .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_pr_watches'")
          .get()
      ).toBeTruthy()
      expect(
        db
          .prepare("SELECT 1 FROM pragma_table_info('items') WHERE name = 'acts_for_accounts'")
          .get()
      ).toBeTruthy()
      // Step 9 raised the write floor to 9, so a 6-step build now opens read-only.
      expect(migrateSqliteSchema(db, BOT_ITEMS_MIGRATIONS.slice(0, 6))).toBe('read-only')
    })
    const reopened = BotItemsStore.open(path)
    expect(reopened.get(uid)).toMatchObject({
      title: 'From main v6',
      actsForAccounts: null,
      assigneeKind: null
    })
    reopened.dispose()
  })

  it('upgrades a main v5 file (#56247) that already has reassign columns without duplicating them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-items-floor-'))
    dirs.push(dir)
    const path = join(dir, 'bot-items.sqlite')
    // Main (#56247) ran steps 1..4 plus assignee_kind/reassign_event at step 5 without acts_for_accounts.
    readFile(path, (db) => {
      expect(migrateSqliteSchema(db, BOT_ITEMS_MIGRATIONS.slice(0, 5))).toBe('current')
    })

    const store = BotItemsStore.open(path)
    expect(store.readOnly).toBe(false)
    const uid = add(store, 'From main v5')
    store.dispose()

    readFile(path, (db) => {
      expect(db.pragma('user_version', { simple: true })).toBe(BOT_ITEMS_MIGRATIONS.length)
      expect(floorOf(db)).toBe(BOT_ITEMS_MIGRATIONS.length)
      expect(
        db
          .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_pr_watches'")
          .get()
      ).toBeTruthy()
    })
    const reopened = BotItemsStore.open(path)
    expect(reopened.get(uid)).toMatchObject({
      title: 'From main v5',
      actsForAccounts: null,
      assigneeKind: null
    })
    reopened.dispose()
  })

  it('orders main steps 5-6 ahead of catch-up step 7, covering-index step 8, and number-seq step 9', () => {
    expect(BOT_ITEMS_MIGRATIONS[4]).toBe(BOT_ITEMS_REASSIGN_STEP)
    expect(BOT_ITEMS_MIGRATIONS[5]).toBe(BOT_ITEMS_PR_WATCH_STEP)
    expect(BOT_ITEMS_MIGRATIONS[6]).toBe(SHARING_PREVIEW_CATCHUP_STEP)
    expect(BOT_ITEMS_MIGRATIONS[7]).toBe(BOT_ITEMS_NEEDS_YOU_ACCOUNTS_INDEX_STEP)
    expect(BOT_ITEMS_MIGRATIONS[8]).toBe(BOT_ITEMS_NUMBER_SEQ_STEP)
  })

  it('adds the column once when a second opener adds it first', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-items-floor-'))
    dirs.push(dir)
    const path = join(dir, 'bot-items.sqlite')
    readFile(path, (db) => migrateSqliteSchema(db, BOT_ITEMS_MIGRATIONS.slice(0, 7)))
    const exec = SyncDatabase.prototype.exec
    let raced = false
    let second: BotItemsStore | undefined
    // The second opener runs to completion between the first one's check and its write.
    const spy = vi.spyOn(SyncDatabase.prototype, 'exec').mockImplementation(function (
      this: SyncDatabase,
      sql: string
    ) {
      if (!raced && (sql === 'BEGIN IMMEDIATE' || sql.includes('acts_for_accounts'))) {
        raced = true
        second = BotItemsStore.open(path)
      }
      return exec.call(this, sql)
    })
    try {
      const first = BotItemsStore.open(path)
      expect(second?.readOnly).toBe(false)
      expect(first.readOnly).toBe(false)
      first.dispose()
    } finally {
      spy.mockRestore()
      second?.dispose()
    }
    expect(
      readFile(path, (db) =>
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM pragma_table_info('items') WHERE name = 'acts_for_accounts'"
          )
          .get()
      )
    ).toEqual({ n: 1 })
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
      floor: BOT_ITEMS_MIGRATIONS.length,
      halfDone: undefined
    })
    db.close()
  })
})
