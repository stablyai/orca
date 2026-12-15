import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from '../../../../sqlite/sync-database'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { readBotMailboxWakePolicy } from '../bot-requests/bot-mailbox-wake-policy'
import { createRootDispatch } from '../root-dispatch-test-fixture'

const runId = 'run_legacy_local'
const NEW_INDEXES = [
  'idx_dispatch_contexts_origin',
  'idx_dispatch_creator_orca_session_id',
  'idx_dispatch_creator_pane_key',
  'idx_bot_requests_send',
  'idx_bot_requests_awaiting',
  'idx_question_threads_awaiting',
  'idx_remote_owned_questions_awaiting',
  'idx_dispatch_contexts_for_message',
  'idx_peer_questions_out_awaiting'
]
const TAKE_COLUMNS = [
  ['bot_requests', 'taken_by'],
  ['bot_requests', 'awaiting'],
  ['question_threads', 'taken_by'],
  ['question_threads', 'awaiting'],
  ['question_threads', 'told'],
  ['remote_owned_questions', 'taken_by'],
  ['remote_owned_questions', 'awaiting'],
  ['remote_owned_questions', 'ended'],
  ['dispatch_contexts', 'for_message_id']
] as const
const BOT_TABLES = [
  'bot_requests',
  'bot_request_outcomes',
  'bot_conversation_acts_for',
  'bot_run_resends',
  'bot_request_pending_notices'
]

describe('v47-v48 bot dispatch migrations', () => {
  // Use and clean a real temp directory: TMPDIR is absent on Windows CI.
  const tempRoots: string[] = []

  afterEach(() => {
    for (const root of tempRoots.splice(0)) {
      rmSync(root, { recursive: true, force: true })
    }
  })

  function dbPath(): string {
    const root = mkdtempSync(join(tmpdir(), 'orca-bot-dispatch-migration-'))
    tempRoots.push(root)
    return join(root, 'orchestration.db')
  }

  function seedWithDispatch(path: string): string {
    const db = new OrchestrationDb(path)
    const task = db.createTask({ runId, spec: 'seeded' })
    createRootDispatch(db, task.id, 'term_seeded')
    db.close()
    return task.id
  }

  function hasIndex(db: OrchestrationDb, name: string): boolean {
    return !!db.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?")
      .get(name)
  }

  function hasTable(db: OrchestrationDb, name: string): boolean {
    return !!db.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(name)
  }

  function expectCurrentSchema(path: string, seededTaskId?: string): void {
    const db = new OrchestrationDb(path)
    try {
      expect(db.db.pragma('user_version', { simple: true })).toBe(58)
      expect(db.hasColumn('dispatch_contexts', 'chat_lineage')).toBe(true)
      expect(db.hasColumn('dispatch_contexts', 'acts_for')).toBe(true)
      expect(db.hasColumn('dispatch_contexts', 'starter_person')).toBe(true)
      expect(db.hasColumn('coordinator_runs', 'starter_person')).toBe(true)
      expect(db.hasColumn('dispatch_contexts', 'progress_note')).toBe(true)
      expect(db.hasColumn('dispatch_contexts', 'progress_updated_at')).toBe(true)
      expect(db.hasColumn('dispatch_contexts', 'brief_fetched_at')).toBe(true)
      expect(db.hasColumn('dispatch_contexts', 'brief_context')).toBe(true)
      expect(TAKE_COLUMNS.filter(([table, column]) => !db.hasColumn(table, column))).toEqual([])
      expect(db.hasColumn('dispatch_contexts', 'creator_turn_source')).toBe(true)
      expect(db.hasColumn('dispatch_contexts', 'origin_ref')).toBe(true)
      expect(db.hasColumn('bot_requests', 'send_key')).toBe(true)
      expect(NEW_INDEXES.filter((name) => !hasIndex(db, name))).toEqual([])
      expect(BOT_TABLES.filter((table) => !hasTable(db, table))).toEqual([])
      if (seededTaskId) {
        expect(db.getDispatchContext(seededTaskId)?.assignee_handle).toBe('term_seeded')
      }
      const task = db.createTask({ runId, spec: 'after open' })
      const dispatch = createRootDispatch(db, task.id, `term_${task.id}`)
      expect(dispatch.creator_turn_source).toBeNull()
      expect(dispatch.origin_ref).toBeNull()
    } finally {
      db.close()
    }
  }

  /** Strip what v47 and v48 add, as a database last opened by a build at v46 has it. */
  function rewindToV46(path: string): void {
    const raw = new Database(path)
    for (const index of NEW_INDEXES) {
      raw.exec(`DROP INDEX IF EXISTS ${index}`)
    }
    raw.exec('ALTER TABLE dispatch_contexts DROP COLUMN origin_ref')
    raw.exec('ALTER TABLE dispatch_contexts DROP COLUMN creator_turn_source')
    for (const table of BOT_TABLES) {
      raw.exec(`DROP TABLE ${table}`)
    }
    raw.pragma('user_version = 46')
    raw.close()
  }

  it('adds who took each question to a v49 database and keeps its rows', () => {
    const path = dbPath()
    const taskId = seedWithDispatch(path)
    const raw = new Database(path)
    for (const index of NEW_INDEXES.slice(4)) {
      raw.exec(`DROP INDEX IF EXISTS ${index}`)
    }
    for (const [table, column] of TAKE_COLUMNS) {
      raw.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`)
    }
    raw.exec('DROP TABLE peer_questions_out')
    raw.pragma('user_version = 49')
    raw.close()

    expectCurrentSchema(path, taskId)
  })

  it('adds passive progress columns when reopening a v51 database and preserves seeded rows', () => {
    const path = dbPath()
    const taskId = seedWithDispatch(path)
    const raw = new Database(path)
    raw.exec('DROP TRIGGER trg_peer_run_dispatch_progress')
    for (const column of ['progress_note', 'progress_updated_at'] as const) {
      raw.exec(`ALTER TABLE dispatch_contexts DROP COLUMN ${column}`)
    }
    raw.pragma('user_version = 51')
    raw.close()

    expectCurrentSchema(path, taskId)
  })

  it('binds a wake policy only when a Home is created, surviving restart until its record is deleted', () => {
    const path = dbPath()
    const policy = { wakeEvery: 4, wakeDeadlineMs: 60_000 }
    const record = { actsFor: [{ kind: 'owner' as const }] }
    const old = new OrchestrationDb(path)
    old.recordBotConversationActsFor('old-home', record)
    old.db.exec('ALTER TABLE bot_conversation_acts_for DROP COLUMN wake_policy')
    old.close()

    const db = new OrchestrationDb(path)
    try {
      expect(() => db.recordBotConversationActsFor('old-home', record, policy)).toThrow(/existing/)
      expect(readBotMailboxWakePolicy(db, 'old-home')).toBeUndefined()
      db.recordBotConversationActsFor('new-home', record, policy)
      db.recordBotConversationActsFor('new-home', record)
    } finally {
      db.close()
    }

    const reopened = new OrchestrationDb(path)
    try {
      expect(readBotMailboxWakePolicy(reopened, 'new-home')).toEqual(policy)
      expect(reopened.getBotConversationActsFor('new-home')).toEqual(record)
      reopened.deleteBotConversationActsFor({ sessionIds: ['new-home'] })
      expect(readBotMailboxWakePolicy(reopened, 'new-home')).toBeUndefined()
    } finally {
      reopened.close()
    }
  })

  it('reads a chat’s acts-for record written before list holders as it was written', () => {
    const path = dbPath()
    new OrchestrationDb(path).close()
    const raw = new Database(path)
    raw.exec('DROP INDEX IF EXISTS idx_bot_conversation_acts_for_list_holder')
    raw.exec('ALTER TABLE bot_conversation_acts_for DROP COLUMN list_holder')
    raw
      .prepare('INSERT INTO bot_conversation_acts_for (session_id, acts_for) VALUES (?, ?)')
      .run('chat-before', JSON.stringify([{ kind: 'owner' }]))
    raw.close()

    const db = new OrchestrationDb(path)
    try {
      expect(db.getBotConversationActsFor('chat-before')).toEqual({ actsFor: [{ kind: 'owner' }] })
      db.recordBotConversationActsFor('chat-after', {
        actsFor: [{ kind: 'owner' }],
        listHolder: 'teammate:a:b'
      })
      expect(db.getBotConversationActsFor('chat-after')?.listHolder).toBe('teammate:a:b')
    } finally {
      db.close()
    }
  })

  it('adds the pending-notice table to a current-version database a build before it wrote', () => {
    const path = dbPath()
    const taskId = seedWithDispatch(path)
    const raw = new Database(path)
    raw.exec('DROP TABLE bot_request_pending_notices')
    raw.close()

    expectCurrentSchema(path, taskId)
  })

  it('opens a fresh database at v48, and again unchanged', () => {
    const path = dbPath()
    expectCurrentSchema(path)
    expectCurrentSchema(path)
  })

  it('migrates a v46 database without the bot columns and keeps its rows', () => {
    const path = dbPath()
    const taskId = seedWithDispatch(path)
    rewindToV46(path)

    expectCurrentSchema(path, taskId)
  })

  it('migrates a v46 database that already has the bot columns, indexes and an early bot mail table', () => {
    const path = dbPath()
    const taskId = seedWithDispatch(path)
    const raw = new Database(path)
    // Early bot builds: no 'status' purpose, no send key, one handoff per bot per request.
    raw.exec(`
      DROP INDEX idx_bot_requests_send;
      DROP TABLE bot_requests;
      CREATE TABLE bot_requests (
        message_id  TEXT PRIMARY KEY,
        root_key    TEXT NOT NULL,
        from_bot_id TEXT,
        to_bot_id   TEXT NOT NULL,
        purpose     TEXT NOT NULL CHECK(purpose IN ('handoff', 'question')),
        depth       INTEGER NOT NULL,
        record      TEXT NOT NULL,
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE UNIQUE INDEX idx_bot_requests_one_handoff ON bot_requests(root_key, to_bot_id)
        WHERE purpose = 'handoff';
      CREATE TABLE bot_request_roots (root_key TEXT PRIMARY KEY);
      INSERT INTO bot_requests (message_id, root_key, to_bot_id, purpose, depth, record)
        VALUES ('msg_early', 'root_early', 'bot_b', 'handoff', 1, '{}');
    `)
    raw.pragma('user_version = 46')
    raw.close()

    expectCurrentSchema(path, taskId)
    const db = new OrchestrationDb(path)
    try {
      expect(db.db.prepare('SELECT message_id, send_key FROM bot_requests').all()).toEqual([
        { message_id: 'msg_early', send_key: null }
      ])
      db.db.exec(`INSERT INTO bot_requests (message_id, root_key, to_bot_id, purpose, depth, record)
        VALUES ('msg_status', 'root_early', 'bot_b', 'status', 1, '{}')`)
      expect(hasIndex(db, 'idx_bot_requests_one_handoff')).toBe(false)
      expect(
        db.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'bot_request_roots'").get()
      ).toBeUndefined()
    } finally {
      db.close()
    }
  })

  it('keeps the bot columns, mail rows and indexes of a v46 database an earlier bots build already shaped', () => {
    const path = dbPath()
    const taskId = seedWithDispatch(path)
    const raw = new Database(path)
    // Earlier bots builds added these unnumbered on every open, leaving user_version at 46.
    raw.exec(`
      UPDATE dispatch_contexts SET creator_turn_source = 'connector', origin_ref = 'item_1';
      INSERT INTO bot_requests (message_id, root_key, to_bot_id, purpose, depth, record, send_key)
        VALUES ('msg_status', 'root_1', 'bot_b', 'status', 1, '{"a":1}', 'send_1');
    `)
    raw.pragma('user_version = 46')
    raw.close()

    expectCurrentSchema(path, taskId)
    const db = new OrchestrationDb(path)
    try {
      expect(
        db.db
          .prepare(
            'SELECT creator_turn_source, origin_ref FROM dispatch_contexts WHERE task_id = ?'
          )
          .get(taskId)
      ).toEqual({ creator_turn_source: 'connector', origin_ref: 'item_1' })
      expect(
        db.db.prepare('SELECT message_id, purpose, record, send_key FROM bot_requests').all()
      ).toEqual([
        { message_id: 'msg_status', purpose: 'status', record: '{"a":1}', send_key: 'send_1' }
      ])
    } finally {
      db.close()
    }
  })

  it('migrates a database an early bot build stamped 47 with only creator_turn_source', () => {
    const path = dbPath()
    const taskId = seedWithDispatch(path)
    const raw = new Database(path)
    raw.exec('DROP INDEX idx_dispatch_contexts_origin')
    raw.exec('ALTER TABLE dispatch_contexts DROP COLUMN origin_ref')
    raw.pragma('user_version = 47')
    raw.close()

    expectCurrentSchema(path, taskId)
  })
})
