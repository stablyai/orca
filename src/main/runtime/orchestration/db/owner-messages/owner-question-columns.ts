import { QUESTION_MAIL_SENDER } from '#shared/owner-messages/owner-message'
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
  ['asker_launch_hash', 'TEXT'],
  ['asker_process', 'TEXT'],
  ['asker_host', 'TEXT'],
  ['answer_mail_id', 'TEXT'],
  ['answer_read_at', 'INTEGER']
]

const INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS idx_owner_messages_asker_launch ON owner_messages(asker_launch_hash)
  WHERE asker_launch_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_owner_messages_asker_incarnation ON owner_messages(asker_incarnation)
  WHERE asker_incarnation IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_owner_messages_answer_mail ON owner_messages(answer_mail_id)
  WHERE answer_mail_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_owner_messages_unread_answer_mail ON owner_messages(answer_mail_id)
  WHERE answer_mail_id IS NOT NULL AND answer_read_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_owner_messages_session ON owner_messages(orca_session_id)
  WHERE orca_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_unread_question_answers ON messages(to_handle)
  WHERE read = 0 AND from_handle = '${QUESTION_MAIL_SENDER}';
CREATE INDEX IF NOT EXISTS idx_messages_question_answer_run ON messages(run_id)
  WHERE from_handle = '${QUESTION_MAIL_SENDER}';
CREATE INDEX IF NOT EXISTS idx_messages_question_answer_to ON messages(to_handle)
  WHERE from_handle = '${QUESTION_MAIL_SENDER}';
`

export function ensureOwnerQuestionColumns(db: Database.Database): void {
  const missing = COLUMNS.filter(([name]) => !hasColumn(db, 'owner_messages', name))
  if (missing.length === 0) {
    db.exec(INDEXES_SQL)
    return
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const [name, definition] of missing) {
      db.exec(`ALTER TABLE owner_messages ADD COLUMN ${name} ${definition}`)
    }
    if (missing.some(([name]) => name === 'state')) {
      db.exec(`UPDATE owner_messages SET state = CASE
        WHEN closed_at IS NULL THEN 'open'
        WHEN kind = 'note' AND closed_by = 'owner' THEN 'read'
        ELSE 'removed' END, updated_at = COALESCE(closed_at, created_at)`)
    }
    const added = new Set(missing.map(([name]) => name))
    if (added.has('answer_read_at') && !added.has('answer_mail_id')) {
      db.exec(`UPDATE owner_messages SET answer_read_at = updated_at
        WHERE answer_mail_id IN (SELECT id FROM messages WHERE read = 1)`)
    }
    db.exec(INDEXES_SQL)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
