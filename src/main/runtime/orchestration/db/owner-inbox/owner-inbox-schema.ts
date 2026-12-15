// The owner inbox's table. Created in place, so it needs no user_version change.
import type { OrchestrationDb } from '../orchestration-db'
import { REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL } from '../pane-key-match'

const TABLE = 'owner_inbox_entries'

const OWNER_INBOX_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS ${TABLE} (
  id               TEXT PRIMARY KEY,
  kind             TEXT NOT NULL CHECK(kind IN ('question', 'note')),
  worktree_id      TEXT,
  pane_key         TEXT,
  orca_session_id  TEXT,
  title            TEXT NOT NULL,
  body             TEXT NOT NULL DEFAULT '',
  ask_json         TEXT,
  state            TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open', 'answered', 'removed', 'read')),
  answer_text      TEXT,
  close_note       TEXT,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  closed_at        INTEGER,
  closed_by        TEXT CHECK(closed_by IN ('agent', 'owner')),
  revision         INTEGER NOT NULL DEFAULT 1,
  asker_incarnation TEXT,
  asker_launch_hash TEXT,
  asker_agent      TEXT,
  asker_model      TEXT
);
CREATE INDEX IF NOT EXISTS idx_owner_inbox_entries_worktree_state
  ON ${TABLE}(worktree_id, state);
CREATE INDEX IF NOT EXISTS idx_owner_inbox_entries_pane_suffix
  ON ${TABLE}(${REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL});
CREATE INDEX IF NOT EXISTS idx_owner_inbox_entries_session ON ${TABLE}(orca_session_id);
`

export function installOwnerInboxSchema(db: OrchestrationDb): void {
  db.db.exec(OWNER_INBOX_SCHEMA_SQL)
}
