import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import {
  JOURNAL_CARD_STATE_MAX_SURFACES,
  ensureJournalCardStateTable,
  readJournalCardStates,
  writeJournalCardState
} from './journal-card-state'

let dir = ''
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('keeps a surface edit until the reply that made it is removed, and caps a chat', () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-card-state-'))
  const db = new Database(join(dir, 'journal.db'))
  db.exec('CREATE TABLE journal_items (session_id TEXT, epoch TEXT, item_id TEXT)')
  db.exec(`INSERT INTO journal_items VALUES ('chat','e','reply-1'),('chat','e','reply-2')`)
  ensureJournalCardStateTable(db)
  const write = (surfaceId: string, itemId: string, now: number, seats = 1) =>
    writeJournalCardState(db, {
      sessionId: 'chat',
      surfaceId,
      itemId,
      base: 1,
      dataModel: { seats },
      now
    })
  write('plan', 'reply-1', 1)
  write('plan', 'reply-1', 2, 7)
  write('db', 'reply-2', 3)
  expect(
    readJournalCardStates(db, 'chat').map((row) => [row.surfaceId, row.dataModel.seats])
  ).toEqual([
    ['db', 1],
    ['plan', 7]
  ])
  // A rewind or delete removes the reply's row; its card's edits go with it.
  db.exec(`DELETE FROM journal_items WHERE item_id='reply-1'`)
  expect(readJournalCardStates(db, 'chat').map((row) => row.surfaceId)).toEqual(['db'])
  for (let index = 0; index < JOURNAL_CARD_STATE_MAX_SURFACES + 5; index += 1) {
    write(`s${index}`, 'reply-2', 10 + index)
  }
  const rows = readJournalCardStates(db, 'chat')
  db.close()
  expect(rows).toHaveLength(JOURNAL_CARD_STATE_MAX_SURFACES)
  expect(rows.some((row) => row.surfaceId === 'db')).toBe(false)
})
