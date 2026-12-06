
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(
  -- Never reuse IDs while orphaned messages may still reference the deleted session.
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent TEXT NOT NULL,
  session_id TEXT NOT NULL,
  -- OpenCode sessions share a store path here; files.path holds the unique synthetic candidate.
  file_path TEXT NOT NULL,
  codex_home TEXT,
  title TEXT NOT NULL,
  cwd TEXT,
  cwd_key TEXT,
  branch TEXT,
  created_at TEXT,
  updated_at TEXT,
  message_count INTEGER NOT NULL DEFAULT 0,
  resume_command TEXT NOT NULL,
  -- Chained digest of the first N messages; only uncapped digests identify a whole transcript.
  content_hash TEXT,
  content_hash_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sessions_agent ON sessions(agent);
CREATE INDEX IF NOT EXISTS sessions_updated_at ON sessions(updated_at);
CREATE INDEX IF NOT EXISTS sessions_cwd_key ON sessions(cwd_key);
CREATE TABLE IF NOT EXISTS files(
  path TEXT PRIMARY KEY,
  dev INTEGER,
  ino INTEGER,
  byte_offset INTEGER NOT NULL,
  mtime_ms REAL NOT NULL,
  size_bytes INTEGER,
  session_row_id INTEGER,
  -- current covers the recorded stat; due needs a whole read; failed did not commit.
  state TEXT NOT NULL DEFAULT 'current',
  fail_count INTEGER NOT NULL DEFAULT 0,
  -- Retry held-out failures only after the source mtime changes.
  failed_mtime_ms REAL,
  -- SHA-256 of bytes [0, byte_offset); lets a reread after restart append instead of replace.
  prefix_hash TEXT
);
CREATE INDEX IF NOT EXISTS files_mtime ON files(mtime_ms);
CREATE INDEX IF NOT EXISTS files_session_mtime ON files(session_row_id, mtime_ms);
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY,
  session_row_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  ts TEXT,
  text_truncated INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS messages_session ON messages(session_row_id);
-- Conversation scope filters user/assistant columns within this table.
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  user_text, assistant_text, tool_text, identifiers, tokenize="unicode61 tokenchars '_.-/+'", detail=full
);

CREATE TRIGGER IF NOT EXISTS search_generation_file_insert AFTER INSERT ON files BEGIN
  INSERT INTO meta(key,value) VALUES ('index_generation','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1;
END;
CREATE TRIGGER IF NOT EXISTS search_generation_file_update AFTER UPDATE ON files BEGIN
  INSERT INTO meta(key,value) VALUES ('index_generation','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1;
END;
CREATE TRIGGER IF NOT EXISTS search_generation_file_delete AFTER DELETE ON files BEGIN
  INSERT INTO meta(key,value) VALUES ('index_generation','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1;
END;
CREATE TRIGGER IF NOT EXISTS search_generation_orphan_reclaim AFTER DELETE ON messages
WHEN NOT EXISTS (SELECT 1 FROM sessions WHERE id = OLD.session_row_id) BEGIN
  INSERT INTO meta(key,value) VALUES ('index_generation','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1;
END;

CREATE VIRTUAL TABLE IF NOT EXISTS messages_vocab USING fts5vocab(messages_fts, 'row');
CREATE TRIGGER IF NOT EXISTS search_tool_purge_floor AFTER INSERT ON messages WHEN NEW.role = 'tool' BEGIN INSERT INTO meta(key,value) VALUES ('tool_purge_floor_rowid',NEW.id-1) ON CONFLICT(key) DO UPDATE SET value=MIN(CAST(value AS INTEGER),CAST(excluded.value AS INTEGER)); END;
