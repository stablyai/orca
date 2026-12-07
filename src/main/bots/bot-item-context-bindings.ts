import type { SqliteMigration } from '../sqlite/sqlite-schema-write-floor'

/** Step 9 (CCO-62): independent four-level context bindings table. Additive table ignored by
 *  older builds (idempotent backfill covers rows written by older builds), so write floor stays 5. */
export const BOT_ITEM_CONTEXT_BINDINGS_STEP: SqliteMigration = {
  raisesWriteFloor: false,
  sql: `
  CREATE TABLE IF NOT EXISTS item_context_bindings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_uid TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('origin','execution','current')),
    group_id TEXT,
    bot_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    tab_id TEXT,
    tab_key TEXT GENERATED ALWAYS AS (COALESCE(tab_id, '')) STORED,
    tab_kind TEXT NOT NULL DEFAULT 'unknown',
    state TEXT NOT NULL CHECK(state IN ('active','detached','closed')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    detached_at INTEGER,
    closed_at INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS uq_item_context_bindings_key
    ON item_context_bindings(item_uid, role, session_id, tab_key);
  CREATE INDEX IF NOT EXISTS idx_item_context_bindings_item_state
    ON item_context_bindings(item_uid, state);
  CREATE INDEX IF NOT EXISTS idx_item_context_bindings_tab_state
    ON item_context_bindings(tab_id, state) WHERE tab_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_item_context_bindings_session_state
    ON item_context_bindings(session_id, state);
  CREATE INDEX IF NOT EXISTS idx_item_context_bindings_group_state
    ON item_context_bindings(group_id, state) WHERE group_id IS NOT NULL;
  `
}
