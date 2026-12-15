import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { JOURNAL_DOMAIN_SCHEMA_001 } from './journal-domain-schema-001'
import { migrateJournalDomainSchema } from './journal-domain-migrations'

// Marks saved before the cause split have no known cause, so each becomes a hold that waits for
// the person; the split runs once, so later marks keep the cause they were written with.
let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-queue-hold-columns-'))
  db = new Database(join(dir, 'journal.db'))
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function holds() {
  return db
    .prepare(`SELECT session_id AS id, queue_reopened_sequence AS reopened,
      queue_held_sequence AS held, queue_restart_released_sequence AS released
      FROM journal_chat_state ORDER BY session_id`)
    .all()
    .map((row) => ({
      id: String(row.id),
      reopened: Number(row.reopened),
      held: Number(row.held),
      released: Number(row.released)
    }))
}

it('backfills every saved reopen mark as held, once', () => {
  db.exec(JOURNAL_DOMAIN_SCHEMA_001)
  db.pragma('user_version = 2')
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence,
    queue_reopened_sequence) VALUES('a','w','e',50,1,42),('b','w','e',9,1,0)`).run()

  migrateJournalDomainSchema(db)
  expect(holds()).toEqual([
    { id: 'a', reopened: 42, held: 42, released: 0 },
    { id: 'b', reopened: 0, held: 0, released: 0 }
  ])

  db.prepare(`UPDATE journal_chat_state SET queue_reopened_sequence=60 WHERE session_id='a'`).run()
  migrateJournalDomainSchema(db)
  expect(holds()[0]).toEqual({ id: 'a', reopened: 60, held: 42, released: 0 })
})

it('creates both columns on a new database', () => {
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('a','w','e',1,1)`).run()
  expect(holds()).toEqual([{ id: 'a', reopened: 0, held: 0, released: 0 }])
})
