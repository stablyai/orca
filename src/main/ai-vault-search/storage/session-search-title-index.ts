import type SyncDatabase from '../../sqlite/sync-database'
import { bumpIndexGeneration } from './session-search-index-generation'

export const SESSION_SEARCH_TITLE_INDEX_OBJECTS = [
  'session_titles_fts',
  'session_titles_insert',
  'session_titles_update',
  'session_titles_delete',
  'sessions_session_id'
] as const

// Keep the marks searchable as tokens of their own while starting a new word after each.
function indexedTitle(column: 'NEW.title' | 'title'): string {
  return `replace(replace(${column}, 'ー', ' ー '), 'ｰ', ' ｰ ')`
}

/**
 * Title words and session ids, so a title or named lookup does not read every session.
 * Triggers keep it current for every writer; the backfill adds only rows the index lacks, so
 * running it again is safe. Prefix indexes keep one- and two-letter queries from merging every
 * word that starts with them. Match the word starts after Japanese prolonged sound marks in
 * aiVaultTitleMatchesTerms, so a search for "api" can reach titles like サーバーAPI.
 */
export const SESSION_SEARCH_TITLE_INDEX_SQL = `
CREATE VIRTUAL TABLE IF NOT EXISTS session_titles_fts USING fts5(
  title, prefix='1 2 3'
);
CREATE TRIGGER IF NOT EXISTS session_titles_insert AFTER INSERT ON sessions
WHEN NEW.title != '' BEGIN
  INSERT INTO session_titles_fts(rowid, title) VALUES (NEW.id, ${indexedTitle('NEW.title')});
END;
CREATE TRIGGER IF NOT EXISTS session_titles_update AFTER UPDATE OF title ON sessions
WHEN OLD.title IS NOT NEW.title BEGIN
  DELETE FROM session_titles_fts WHERE rowid = OLD.id;
  INSERT INTO session_titles_fts(rowid, title) SELECT NEW.id, ${indexedTitle('NEW.title')} WHERE NEW.title != '';
END;
CREATE TRIGGER IF NOT EXISTS session_titles_delete AFTER DELETE ON sessions BEGIN
  DELETE FROM session_titles_fts WHERE rowid = OLD.id;
END;
INSERT INTO session_titles_fts(rowid, title)
  SELECT id, ${indexedTitle('title')} FROM sessions
  WHERE title != '' AND id NOT IN (SELECT rowid FROM session_titles_fts);
CREATE INDEX IF NOT EXISTS sessions_session_id ON sessions(session_id);
`

function hasLegacyTitleIndex(db: SyncDatabase): boolean {
  // Schema repair can recreate a missing table or trigger alongside older objects.
  return Boolean(
    db
      .prepare(`
        SELECT 1 FROM sqlite_master
        WHERE (name = 'session_titles_fts' AND instr(sql, 'tokenize='))
           OR (name IN ('session_titles_insert', 'session_titles_update') AND instr(sql, ?) = 0)
        LIMIT 1
      `)
      .get(indexedTitle('NEW.title'))
  )
}

/** Replace just the derived title index and its writers on first open with the new token boundaries. */
export function upgradeSessionSearchTitleIndex(db: SyncDatabase): void {
  if (!hasLegacyTitleIndex(db)) {
    return
  }
  try {
    db.exec('BEGIN IMMEDIATE')
    // Another writer may have upgraded the index while we waited for the lock.
    if (hasLegacyTitleIndex(db)) {
      db.exec('DROP TRIGGER IF EXISTS session_titles_insert')
      db.exec('DROP TRIGGER IF EXISTS session_titles_update')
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
