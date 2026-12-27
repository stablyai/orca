// #83551: Orca reads the background tasks of each open Claude chat at a restart, and the automation
// results when it hands over a person's message. The journal keeps no table statistics, so without a
// named index SQLite opened nearly every row of a long chat to find a few.
import type Database from '../../sqlite/sync-database'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  PREVIEW_PREFIX,
  previewJournalDatabase,
  previewJournalReads
} from './items/journal-preview-rows.test-support'
import { readJournalDomainClaudeIdentities } from './provider-history/journal-sql-claude-identities'

let db: Database.Database

beforeEach(() => {
  db = previewJournalDatabase()
})
afterEach(() => db.close())

/** SQLite's plan for the one query containing `part` that `read` really prepares. */
async function planOf(
  part: string,
  read: () => unknown,
  ...params: (string | number)[]
): Promise<string> {
  const prepare = vi.spyOn(db, 'prepare')
  await read()
  const queries = prepare.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes(part))
  prepare.mockRestore()
  expect(queries).toHaveLength(1)
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${queries[0]}`).all(...PREVIEW_PREFIX, ...params)
  return plan.map((row) => String(row.detail)).join('\n')
}

it('finds background tasks by item key instead of opening every message', async () => {
  const read = () => readJournalDomainClaudeIdentities(db, PREVIEW_PREFIX)
  expect(await planOf("'background-task'", read, 'a', 'b')).toContain(
    '(session_id=? AND epoch=? AND item_id>? AND item_id<?)'
  )
})

it('finds automation results by kind instead of walking the chat', async () => {
  const { automationResultNotes } = previewJournalReads(db)
  expect(await planOf("kind='status'", automationResultNotes, 0)).toContain(
    'journal_items_kind (session_id=? AND epoch=? AND kind=?)'
  )
})
