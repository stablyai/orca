import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openJournalDomainDatabase } from '../database/journal-domain-database'
import { runJournalTransaction } from '../database/journal-database'
import { JOURNAL_ASYNC_QUESTION_INDEXES } from '../database/journal-async-question-index'
import { installJournalEndedTurnCounts } from '../database/journal-ended-turn-counts'
import {
  journalItemIndexedColumns,
  writeJournalDomainItemRow,
  type JournalItemRowColumn
} from './journal-domain-item-row-write'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const PREFIX = ['chat', 'epoch'] as const
// Values index predicates test for, so each change also moves the row in or out of partial indexes.
const TEXT: Record<string, readonly [string, string]> = {
  kind: ['turn', 'message'],
  message_role: ['assistant', 'user'],
  lifecycle_state: ['running', 'interrupted'],
  payload_json: ['{"body":{"kind":"turn"}}', '{"body":{"from":"x","t":"request_user_input_async"}}']
}

function value(column: string, type: string, side: 0 | 1): JournalItemRowColumn[1] {
  if (type === 'INTEGER') {
    return side
  }
  if (type === 'REAL') {
    return side + 0.5
  }
  if (type === 'BLOB') {
    return new Uint8Array([side, 7])
  }
  return TEXT[column]?.[side] ?? `${column}-${side}`
}

it('a save that changes any one column leaves the row and every index exact', () => {
  const dir = mkdtempSync(join(tmpdir(), 'item-row-write-'))
  dirs.push(dir)
  const { db } = openJournalDomainDatabase(join(dir, 'journal.db'))
  // The writer worker adds these after open, before its first save.
  db.exec(JOURNAL_ASYNC_QUESTION_INDEXES)
  runJournalTransaction(db, (writer) => installJournalEndedTurnCounts(writer))
  const columns = db
    .prepare(`SELECT name, type FROM pragma_table_info('journal_items')`)
    .all()
    .map((row) => ({ name: String(row.name), type: String(row.type) }))
    .filter(({ name }) => !['session_id', 'epoch', 'item_id'].includes(name))
  // SQLite's own plan says which columns an UPDATE must maintain an index for.
  const maintainsIndex = (column: string) =>
    db
      .prepare(
        `EXPLAIN UPDATE journal_items SET ${column}=? WHERE session_id=? AND epoch=? AND item_id=?`
      )
      .all()
      .some(({ opcode }) => opcode === 'IdxInsert' || opcode === 'IdxDelete')
  const indexed = journalItemIndexedColumns(db)
  expect(
    columns.filter(({ name }) => indexed.has(name) !== maintainsIndex(name)).map(({ name }) => name)
  ).toEqual([])

  const row = (side: (name: string) => 0 | 1): JournalItemRowColumn[] =>
    columns.map(({ name, type }) => [name, value(name, type, side(name))])
  const save = (values: JournalItemRowColumn[]) => {
    runJournalTransaction(db, () => writeJournalDomainItemRow(db, PREFIX, 'item', values))
    const stored = db
      .prepare('SELECT * FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?')
      .get(...PREFIX, 'item')!
    for (const [name, expected] of values) {
      expect([name, stored[name]]).toEqual([name, expected])
    }
    expect(db.prepare('PRAGMA integrity_check').get()!.integrity_check).toBe('ok')
  }

  for (const base of [0, 1] as const) {
    save(row(() => base))
    for (const { name } of columns) {
      save(row((column) => (column === name ? (base === 0 ? 1 : 0) : base)))
      save(row(() => base))
    }
  }
  db.close()
})

it('ended-turn count installer preserves counts across reopen, trigger repair, and rollback', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ended-turn-counts-'))
  dirs.push(dir)
  const dbPath = join(dir, 'journal.db')
  const seed = (db: ReturnType<typeof openJournalDomainDatabase>['db']) => {
    const insert = db.prepare(
      `INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,hidden,turn_marker,context_clear,lifecycle_state,turn_id,payload_json)
       VALUES(?,?,?,?,1,?,0,1,?,1,0,?,?,'{"body":{"kind":"turn"}}')`
    )
    insert.run(...PREFIX, 'ended-a', 1, 1, 0, 'completed', 'turn-1')
    insert.run(...PREFIX, 'ended-b', 2, 2, 0, 'completed', 'turn-1')
    insert.run(...PREFIX, 'running', 3, 3, 0, 'running', 'turn-2')
    insert.run(...PREFIX, 'hidden', 4, 4, 1, 'completed', 'turn-3')
  }

  let { db } = openJournalDomainDatabase(dbPath)
  const versionBefore = Number(db.pragma('user_version', { simple: true }))
  seed(db)
  // Interrupted initial install rolls back completely.
  expect(() =>
    runJournalTransaction(db, (writer) => {
      installJournalEndedTurnCounts(writer)
      throw new Error('interrupted')
    })
  ).toThrow('interrupted')
  expect(
    db
      .prepare(
        `SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='journal_ended_turns_insert'`
      )
      .get()
  ).toBeUndefined()

  runJournalTransaction(db, (writer) => installJournalEndedTurnCounts(writer))
  db.close()

  ;({ db } = openJournalDomainDatabase(dbPath))
  runJournalTransaction(db, (writer) => installJournalEndedTurnCounts(writer))
  expect(db.prepare('SELECT session_id,epoch,count FROM journal_ended_turn_counts').all()).toEqual([
    { session_id: 'chat', epoch: 'epoch', count: 1 }
  ])
  expect(
    db.prepare('SELECT turn_id,rows FROM journal_ended_turn_rows ORDER BY turn_id').all()
  ).toEqual([{ turn_id: 'turn-1', rows: 2 }])

  db.prepare(`UPDATE journal_items SET lifecycle_state='completed' WHERE item_id='running'`).run()
  expect(db.prepare('SELECT count FROM journal_ended_turn_counts').get()).toEqual({ count: 2 })
  expect(
    db.prepare('SELECT turn_id,rows FROM journal_ended_turn_rows ORDER BY turn_id').all()
  ).toEqual([
    { turn_id: 'turn-1', rows: 2 },
    { turn_id: 'turn-2', rows: 1 }
  ])

  db.prepare(`DELETE FROM journal_items WHERE item_id='ended-a'`).run()
  expect(db.prepare('SELECT count FROM journal_ended_turn_counts').get()).toEqual({ count: 2 })
  expect(
    db.prepare(`SELECT rows FROM journal_ended_turn_rows WHERE turn_id='turn-1'`).get()
  ).toEqual({ rows: 1 })
  db.prepare(`DELETE FROM journal_items WHERE item_id='ended-b'`).run()
  expect(db.prepare('SELECT count FROM journal_ended_turn_counts').get()).toEqual({ count: 1 })
  expect(
    db.prepare('SELECT turn_id,rows FROM journal_ended_turn_rows ORDER BY turn_id').all()
  ).toEqual([{ turn_id: 'turn-2', rows: 1 }])

  // Missing secondary trigger is repaired without repopulating counts.
  db.exec('DROP TRIGGER journal_ended_turns_delete')
  runJournalTransaction(db, (writer) => installJournalEndedTurnCounts(writer))
  expect(
    db
      .prepare(
        `SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='journal_ended_turns_delete'`
      )
      .get()
  ).toBeDefined()
  expect(db.prepare('SELECT count FROM journal_ended_turn_counts').get()).toEqual({ count: 1 })
  expect(Number(db.pragma('user_version', { simple: true }))).toBe(versionBefore)
  expect(db.prepare('PRAGMA integrity_check').get()!.integrity_check).toBe('ok')
  db.close()
})
