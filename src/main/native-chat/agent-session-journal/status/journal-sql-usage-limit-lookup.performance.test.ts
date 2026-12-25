import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { buildJournalDeferredIndexes } from '../database/journal-deferred-indexes'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../database/journal-domain-schema-001'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import {
  JOURNAL_ITEMS_TURN_WORK_POSITION_INDEX,
  JOURNAL_ITEMS_USAGE_LIMIT_STATUS_INDEX
} from '../database/journal-submission-window-indexes'
import { readJournalSqlProjection } from '../sql-reader/journal-sql-read-transaction'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { readTerminalUsageLimitStatus } from './journal-sql-usage-limit-lookup'

function disposableDb(path: string, options?: ConstructorParameters<typeof Database>[1]) {
  const db = new Database(path, options)
  return Object.assign(db, { [Symbol.dispose]: () => db.close() })
}

function seedRefusal(db: Database) {
  db.exec(`WITH rows(epoch, id, ordinal, sequence_index, turn_id, hidden, kind, payload) AS (
    VALUES ('epoch','refusal',1,1,'turn',0,'status','{"observedAt":123,"body":{"failure":{"kind":"usageLimitReached"}}}'),
           ('epoch','later-work',2,2,'other-turn',0,'tool-call','{}'),
           ('epoch','hidden-work',3,3,'turn',1,'message','{}'),
           ('earlier-epoch','old-work',4,4,'turn',0,'message','{}')
  )
  INSERT INTO journal_items(
    session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
    turn_item_id, hidden, root, kind, payload_json
  )
  SELECT 'chat',epoch,id,ordinal,1,1000,sequence_index,1,turn_id,hidden,
         CASE WHEN kind='status' THEN 1 ELSE 0 END,kind,payload FROM rows`)
}

function seedRows(db: Database, rows: number, sequence: string, turn: string, kind = 'message') {
  db.prepare(`WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n<?)
    INSERT INTO journal_items(
      session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
      turn_item_id, kind, payload_json
    )
    SELECT 'chat','epoch',?||n,4+n,1,${sequence},0,1,?,?,'{}' FROM rows`).run(
    rows,
    kind + turn,
    turn,
    kind
  )
}

function openSchema(db: Database, indexes: string) {
  if (indexes !== 'fresh') {
    db.exec(JOURNAL_DOMAIN_SCHEMA_001)
    db.pragma('user_version = 2')
  }
  migrateJournalDomainSchema(db)
  if (indexes === 'usage') {
    db.exec(JOURNAL_ITEMS_USAGE_LIMIT_STATUS_INDEX)
  }
  if (indexes === 'work') {
    db.exec(JOURNAL_ITEMS_TURN_WORK_POSITION_INDEX)
  }
}

it.each(['fresh', 'frozen', 'usage', 'work'])(
  'bounds isolated recovery lookups across upgrade schemas (%s)',
  (indexes) => {
    for (const [rows, sequence, turn] of [
      [1_000, '999', 'turn'],
      [100_000, '1000', 'turn'],
      [1_000, '1000+n', 'other-turn'],
      [100_000, '1000+n', 'other-turn']
    ] as const) {
      using db = disposableDb(':memory:')
      openSchema(db, indexes)
      seedRefusal(db)
      seedRows(db, rows, sequence, turn)
      expect(buildJournalDeferredIndexes(db)).toBe(true)
      const scope = new JournalSqlScope(db, 'chat', 'epoch')
      using prepare = vi.spyOn(db, 'prepare')
      expect(readTerminalUsageLimitStatus(scope, 'turn')).toEqual({ observedAt: 123 })
      expect(scope.work.rows).toBeLessThanOrEqual(70)
      expect(prepare.mock.calls.flat()).not.toContainEqual(expect.stringContaining('LIMIT 256'))
      if (indexes === 'usage') {
        prepare.mockClear()
        expect(readTerminalUsageLimitStatus(scope, 'other-turn')).toBeNull()
        expect(prepare.mock.calls.flat()).not.toContainEqual(expect.stringContaining('LIMIT 65'))
      }
      db.exec("UPDATE journal_items SET turn_item_id='turn' WHERE item_id='later-work'")
      expect(readTerminalUsageLimitStatus(scope, 'turn')).toBeNull()
    }
  }
)

it('uses reverse position evidence before paging an overflowing turn', () => {
  using db = disposableDb(':memory:')
  openSchema(db, 'frozen')
  seedRefusal(db)
  seedRows(db, 128, '1000+n', 'turn')
  seedRows(db, 128, 'n', 'unrelated', 'status')
  const scope = new JournalSqlScope(db, 'chat', 'epoch')
  expect(readTerminalUsageLimitStatus(scope, 'turn')).toBeNull()
  expect(scope.work.rows).toBe(195)
})

it('pages only visible rows of the target turn inside one read-only WAL snapshot', () => {
  const path = mkdtempSync(join(tmpdir(), 'orca-usage-overflow-'))
  try {
    const filename = join(path, 'journal.sqlite')
    using writer = disposableDb(filename)
    writer.pragma('journal_mode = WAL')
    openSchema(writer, 'frozen')
    seedRows(writer, 511, 'n', 'turn')
    seedRefusal(writer)
    seedRows(writer, 128, '2000+n', 'other-turn', 'status')
    writer.exec(
      "INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES ('chat','ws','epoch')"
    )
    using reader = disposableDb(filename, { readonly: true })
    const read = () =>
      readJournalSqlProjection(reader, 'chat', (scope) => [
        readTerminalUsageLimitStatus(scope, 'turn'),
        scope.work.rows
      ])
    expect(read()).toEqual([{ observedAt: 123 }, 707])
    writer.exec("UPDATE journal_items SET sequence=1900 WHERE item_id='messageturn300'")
    expect(read()).toEqual([null, 707])
    writer.exec(`UPDATE journal_items SET sequence=1901,payload_json='{"body":{"failure":{"kind":"usageLimitReached"}}}'
      WHERE item_id='refusal'`)
    expect(read()).toEqual([{}, 707])
  } finally {
    rmSync(path, { recursive: true, force: true })
  }
})
