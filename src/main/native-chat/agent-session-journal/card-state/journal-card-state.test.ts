import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import {
  ensureJournalCardStateTable,
  readJournalCardStates,
  writeJournalCardState
} from './journal-card-state'

let dir = ''
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('merges two devices’ edits, drops stale ones, and keeps them only while the card’s reply exists', () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-card-state-'))
  const db = new Database(join(dir, 'journal.db'))
  db.exec('CREATE TABLE journal_chat_state (session_id TEXT PRIMARY KEY, epoch TEXT)')
  db.exec('CREATE TABLE journal_items (session_id TEXT, epoch TEXT, item_id TEXT)')
  db.exec(`INSERT INTO journal_chat_state VALUES ('chat','e')`)
  db.exec(`INSERT INTO journal_items VALUES ('chat','e','reply-1')`)
  ensureJournalCardStateTable(db)
  const write = (patches: Record<string, unknown>, base = 1) =>
    writeJournalCardState(db, {
      sessionId: 'chat',
      surfaceId: 'form',
      itemId: 'reply-1',
      base,
      patches,
      now: 1_700_000_000_000
    })
  const read = () => readJournalCardStates(db, 'chat', ['form']).map((row) => row.patches)
  // The desktop names the project; the phone ticks a box.
  expect(write({ '/name': 'Trail' })).toBe(true)
  write({ '/agree': true })
  expect(read()).toEqual([{ '/name': 'Trail', '/agree': true }])
  // A later agent update moved the card on: edits made on it start over, older ones are dropped.
  write({ '/name': 'v2' }, 2)
  expect(write({ '/agree': false }, 1)).toBe(false)
  expect(read()).toEqual([{ '/name': 'v2' }])
  // Merged edits past the cap are refused whole.
  expect(write({ '/notes': 'x'.repeat(17 * 1024) }, 2)).toBe(false)
  // A rewind or delete removes the reply; its card's edits go, and a late write lands nowhere.
  db.exec(`DELETE FROM journal_items WHERE item_id='reply-1'`)
  expect(read()).toEqual([])
  write({ '/name': 'late' }, 2)
  const rows = db.prepare('SELECT count(*) AS n FROM journal_card_state').get()
  db.close()
  expect(rows).toEqual({ n: 0 })
})
