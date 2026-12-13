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
 * word that starts with them.
 */
export const SESSION_SEARCH_TITLE_INDEX_SQL = `
CREATE VIRTUAL TABLE IF NOT EXISTS session_titles_fts USING fts5(
  title, tokenize='unicode61', prefix='1 2 3'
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
