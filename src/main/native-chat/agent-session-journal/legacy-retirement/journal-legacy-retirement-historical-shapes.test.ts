import { expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { companions, olderOrcaChat, profile, queue } from './journal-legacy-retirement.test-fixture'
import { v1_4_219Journal } from './journal-legacy-v1-4-219.test-fixture'

// Journals carrying shapes earlier builds left behind: v1.4.219's queued_message_pauses table and
// the hourly builds' queued_messages.source_json column.

const savedRetirement = (db: Database.Database) =>
  JSON.parse(
    String(
      db
        .prepare(
          "SELECT value FROM agent_session_store_meta WHERE key='journal.legacy-retirement.v2'"
        )
        .get()?.value ?? 'null'
    )
  )

it('keeps recordless history v1.4.219 wrote, with or without its Stop pauses, upgraded or not', async () => {
  const shapes = [
    (filename: string) => v1_4_219Journal(filename, 'unopened', false),
    // As Stop left it: a pause and the cards still waiting.
    (filename: string) => {
      v1_4_219Journal(filename, 'unopened', true)
      queue(filename, 'unopened', 'queued before Stop in v1.4.219')
    },
    // A later build's writable open upgrades the rest of the file, never the pause table.
    (filename: string) => {
      v1_4_219Journal(filename, 'unopened', true)
      olderOrcaChat(filename, 'continued-later')
    }
  ]
  for (const original of shapes) {
    const older = await profile({ original })
    await older.launch().run()
    expect(companions(older.filename)).toContain(older.filename)
    expect(savedRetirement(older.db)).toMatchObject({ phase: 'refused', reason: 'source-history' })
  }
})

it('keeps a journal whose pause table is not the one v1.4.219 created, or a table no build named', async () => {
  const reshaped = [
    'ALTER TABLE queued_message_pauses ADD COLUMN body_json TEXT',
    'ALTER TABLE queued_message_pauses ADD COLUMN body_json TEXT GENERATED ALWAYS AS (reason) VIRTUAL',
    'CREATE TABLE "constructor" (value TEXT)',
    // An accepted marker table's extra column would go unread.
    'ALTER TABLE journal_imports ADD COLUMN payload_json TEXT',
    'ALTER TABLE journal_set_aside ADD COLUMN payload_json TEXT',
    'ALTER TABLE queued_message_pauses DROP COLUMN recorded_at',
    // The retired column belongs to the queue only.
    'ALTER TABLE journal_rows ADD COLUMN source_json TEXT'
  ]
  for (const change of reshaped) {
    const older = await profile({
      original: (filename) => {
        v1_4_219Journal(filename, 'unopened', true)
        const db = new Database(filename)
        db.exec(change)
        db.close()
      }
    })
    await older.launch().run()
    expect(companions(older.filename)).toContain(older.filename)
    expect(savedRetirement(older.db)).toMatchObject({
      phase: 'refused',
      reason: 'source-inventory'
    })
  }
})
