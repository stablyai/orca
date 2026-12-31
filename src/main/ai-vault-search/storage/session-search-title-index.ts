import type SyncDatabase from '../../sqlite/sync-database'
import { bumpIndexGeneration } from './session-search-index-generation'

export const SESSION_SEARCH_TITLE_INDEX_OBJECTS = [
  'session_titles_fts',
  'session_titles_insert',
  'session_titles_update',
  'session_titles_delete',
  'sessions_session_id'
] as const

/**
 * Title words and session ids, so a title or named lookup does not read every session.
 * Triggers keep it current for every writer; the backfill adds only rows the index lacks, so
 * running it again is safe. Prefix indexes keep one- and two-letter queries from merging every
 * word that starts with them. Match the word starts after Japanese prolonged sound marks in
 * aiVaultTitleMatchesTerms, so a search for "api" can reach titles like サーバーAPI.
 */
export const SESSION_SEARCH_TITLE_INDEX_SQL = `
CREATE VIRTUAL TABLE IF NOT EXISTS session_titles_fts USING fts5(
  title, tokenize="unicode61 separators 'ーｰ'", prefix='1 2 3'
);
CREATE TRIGGER IF NOT EXISTS session_titles_insert AFTER INSERT ON sessions
WHEN NEW.title != '' BEGIN
  INSERT INTO session_titles_fts(rowid, title) VALUES (NEW.id, NEW.title);
END;
CREATE TRIGGER IF NOT EXISTS session_titles_update AFTER UPDATE OF title ON sessions
WHEN OLD.title IS NOT NEW.title BEGIN
  DELETE FROM session_titles_fts WHERE rowid = OLD.id;
  INSERT INTO session_titles_fts(rowid, title) SELECT NEW.id, NEW.title WHERE NEW.title != '';
END;
CREATE TRIGGER IF NOT EXISTS session_titles_delete AFTER DELETE ON sessions BEGIN
  DELETE FROM session_titles_fts WHERE rowid = OLD.id;
END;
INSERT INTO session_titles_fts(rowid, title)
  SELECT id, title FROM sessions
  WHERE title != '' AND id NOT IN (SELECT rowid FROM session_titles_fts);
CREATE INDEX IF NOT EXISTS sessions_session_id ON sessions(session_id);
`

function hasLegacyTitleTokenizer(db: SyncDatabase): boolean {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'session_titles_fts'")
    .get()
  return typeof row?.sql === 'string' && row.sql.includes("tokenize='unicode61'")
}

/** FTS5 cannot change tokenizers in place. Replace just the derived title index on writer open. */
export function upgradeSessionSearchTitleIndex(db: SyncDatabase): void {
  if (!hasLegacyTitleTokenizer(db)) {
    return
  }
  try {
    db.exec('BEGIN IMMEDIATE')
    // Another writer may have upgraded the index while we waited for the lock.
    if (hasLegacyTitleTokenizer(db)) {
      db.exec('DROP TABLE session_titles_fts')
      db.exec(SESSION_SEARCH_TITLE_INDEX_SQL)
      // Existing page cursors were ranked without the newly searchable titles.
      bumpIndexGeneration(db)
    }
    db.exec('COMMIT')
  } catch (error) {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
    // The previous index still answers searches; the next writer open tries again.
    console.warn(
      '[ai-vault-search] title index upgrade failed:',
      error instanceof Error ? error.name : 'IndexError'
    )
  }
}
