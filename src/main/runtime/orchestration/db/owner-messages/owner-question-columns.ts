// The columns a question and its answer need beyond what an agent's message has. Added in place, so a
// database an earlier build created keeps its messages, read as the states their closing meant.
import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from '../schema/schema-column-probes'

const COLUMNS: readonly [name: string, definition: string][] = [
  ['state', "TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open', 'answered', 'removed', 'read'))"],
  ['ask_json', 'TEXT'],
  ['answer_text', 'TEXT'],
  ['close_note', 'TEXT'],
  ['updated_at', 'INTEGER NOT NULL DEFAULT 0'],
  ['revision', 'INTEGER NOT NULL DEFAULT 1'],
  ['asker_incarnation', 'TEXT'],
  ['asker_launch_hash', 'TEXT']
]

export function ensureOwnerQuestionColumns(db: Database.Database): void {
  const missing = COLUMNS.filter(([name]) => !hasColumn(db, 'owner_messages', name))
  if (missing.length === 0) {
    return
  }
  // One write, so an interrupted upgrade never leaves the states unset.
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const [name, definition] of missing) {
      db.exec(`ALTER TABLE owner_messages ADD COLUMN ${name} ${definition}`)
    }
    if (missing.some(([name]) => name === 'state')) {
      // Before states, a closed message was one its agent removed or its owner cleared (read, for a note).
      db.exec(`UPDATE owner_messages SET state = CASE
        WHEN closed_at IS NULL THEN 'open'
        WHEN kind = 'note' AND closed_by = 'owner' THEN 'read'
        ELSE 'removed' END, updated_at = COALESCE(closed_at, created_at)`)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
