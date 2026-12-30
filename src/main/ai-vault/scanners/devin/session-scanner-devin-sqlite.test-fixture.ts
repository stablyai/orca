import Database from '../../../sqlite/sync-database'

/** A WAL-mode Devin sessions.db with the sessions and message_nodes columns the scanner reads. */
export function openDevinSessionsFixture(dbPath: string): Database {
  const writer = new Database(dbPath)
  writer.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA wal_autocheckpoint = 0;
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, working_directory TEXT NOT NULL, backend_type TEXT NOT NULL,
      model TEXT NOT NULL, agent_mode TEXT NOT NULL, created_at INTEGER NOT NULL,
      last_activity_at INTEGER NOT NULL, title TEXT, main_chain_id INTEGER,
      workspace_dirs TEXT, hidden INTEGER NOT NULL DEFAULT 0, metadata TEXT
    );
    CREATE TABLE message_nodes (
      row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, node_id INTEGER NOT NULL,
      parent_node_id INTEGER, chat_message TEXT NOT NULL, created_at INTEGER NOT NULL, metadata TEXT,
      FOREIGN KEY (session_id) REFERENCES sessions(id), UNIQUE (session_id, node_id)
    );
  `)
  return writer
}
