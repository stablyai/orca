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

it('merges two devices’ edits, and keeps them only while the reply that made the card exists', () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-card-state-'))
  const db = new Database(join(dir, 'journal.db'))
  db.exec('CREATE TABLE journal_items (session_id TEXT, epoch TEXT, item_id TEXT)')
  db.exec(`INSERT INTO journal_items VALUES ('chat','e','reply-1')`)
  ensureJournalCardStateTable(db)
  const write = (dataModel: Record<string, unknown>, changed: string[], base = 1) =>
    writeJournalCardState(db, {
      sessionId: 'chat',
      surfaceId: 'form',
      itemId: 'reply-1',
      base,
      dataModel,
      changed,
      now: Date.now()
    })
  const read = () => readJournalCardStates(db, 'chat', ['form']).map((row) => row.dataModel)
  // The desktop names the project; the phone, from its older copy, ticks a box.
  write({ name: 'Trail', agree: false }, ['/name'])
  write({ name: '', agree: true }, ['/agree'])
  expect(read()).toEqual([{ name: 'Trail', agree: true }])
  // A later agent update moved the card on: an edit made on it replaces the older one whole.
  write({ name: 'v2', agree: false }, ['/name'], 2)
  expect(read()).toEqual([{ name: 'v2', agree: false }])
  // A rewind or delete removes the reply; its card's edits go, and a late write lands nowhere.
  db.exec(`DELETE FROM journal_items WHERE item_id='reply-1'`)
  expect(read()).toEqual([])
  write({ name: 'late' }, ['/name'], 2)
  const rows = db.prepare('SELECT count(*) AS n FROM journal_card_state').get()
  db.close()
  expect(rows).toEqual({ n: 0 })
})
