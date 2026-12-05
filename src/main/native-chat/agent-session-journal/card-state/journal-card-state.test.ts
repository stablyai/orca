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

function openJournal(): Database.Database {
  dir = mkdtempSync(join(tmpdir(), 'orca-card-state-'))
  const db = new Database(join(dir, 'journal.db'))
  db.exec('CREATE TABLE journal_chat_state (session_id TEXT PRIMARY KEY, epoch TEXT)')
  db.exec(
    'CREATE TABLE journal_items (session_id TEXT, epoch TEXT, item_id TEXT, PRIMARY KEY(session_id, epoch, item_id))'
  )
  db.exec(`INSERT INTO journal_chat_state VALUES ('chat','e1')`)
  db.exec(`INSERT INTO journal_items VALUES ('chat','e1','reply-1'),('chat','e1','reply-2')`)
  ensureJournalCardStateTable(db)
  return db
}

function writer(db: Database.Database) {
  return (patches: Record<string, unknown>, base = 1, atItemId = 'reply-1') =>
    writeJournalCardState(db, {
      sessionId: 'chat',
      surfaceId: 'form',
      itemId: 'reply-1',
      atItemId,
      base,
      patches,
      now: 1_700_000_000_000
    })
}

const readPatches = (db: Database.Database) =>
  readJournalCardStates(db, 'chat', ['form']).map((row) => row.patches)

it('merges two devices’ edits, refuses stale or oversized ones, and keeps them only while the card’s reply exists', () => {
  const db = openJournal()
  const write = writer(db)
  // The desktop names the project; the phone ticks a box.
  expect(write({ '/name': 'Trail' })).toBeNull()
  write({ '/agree': true })
  expect(readPatches(db)).toEqual([{ '/name': 'Trail', '/agree': true }])
  // A later agent update moved the card on: edits made on it start over, older ones are refused.
  write({ '/name': 'v2' }, 2, 'reply-2')
  expect(write({ '/agree': false }, 1)).toBe('stale')
  expect(readPatches(db)).toEqual([{ '/name': 'v2' }])
  // Merged edits past the cap are refused whole; the cap counts characters as the request schema does.
  expect(write({ '/notes': 'x'.repeat(17 * 1024) }, 2, 'reply-2')).toBe('too-large')
  expect(write({ '/notes': '漢'.repeat(6000) }, 2, 'reply-2')).toBeNull()
  // A rewind or delete removes the reply; its card's edits go, and a late write stores nothing.
  db.exec(`DELETE FROM journal_items WHERE item_id='reply-1'`)
  expect(readPatches(db)).toEqual([])
  expect(write({ '/name': 'late' }, 2, 'reply-2')).toBe('gone')
  const rows = db.prepare('SELECT count(*) AS n FROM journal_card_state').get()
  db.close()
  expect(rows).toEqual({ n: 0 })
})

it('drops edits made after an update a rewind removed, so the rebuilt card saves again', () => {
  const db = openJournal()
  const write = writer(db)
  // Edits made once reply-2 had updated the card (base 2).
  expect(write({ '/name': 'after update' }, 2, 'reply-2')).toBeNull()
  // The rewind removes reply-2 only; the card is back at base 1.
  db.exec(`DELETE FROM journal_items WHERE item_id='reply-2'`)
  expect(readPatches(db)).toEqual([])
  expect(write({ '/name': 'rebuilt' }, 1)).toBeNull()
  expect(readPatches(db)).toEqual([{ '/name': 'rebuilt' }])
  db.close()
})

it('keeps edits for a reply a newer epoch copied when the old epoch retires', () => {
  const db = openJournal()
  const write = writer(db)
  write({ '/name': 'Trail' })
  // A fork: the new epoch copies reply-1 but not reply-2.
  db.exec(`INSERT INTO journal_items VALUES ('chat','e2','reply-1')`)
  db.exec(`UPDATE journal_chat_state SET epoch='e2'`)
  db.exec(`DELETE FROM journal_items WHERE epoch='e1'`)
  expect(readPatches(db)).toEqual([{ '/name': 'Trail' }])
  // Deleting it from the current epoch still removes its edits.
  db.exec(`DELETE FROM journal_items WHERE epoch='e2' AND item_id='reply-1'`)
  expect(readPatches(db)).toEqual([])
  const rows = db.prepare('SELECT count(*) AS n FROM journal_card_state').get()
  db.close()
  expect(rows).toEqual({ n: 0 })
})
