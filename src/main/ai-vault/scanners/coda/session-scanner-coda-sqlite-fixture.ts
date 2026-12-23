import SyncDatabase from '../../../sqlite/sync-database'

// Mirror the coda.db schema the scanner queries (sessions + messages).

const CODA_SCHEMA = `
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY, parent_session_id TEXT, parent_message_id TEXT, relationship TEXT,
    project_dir TEXT, title TEXT, provider_key TEXT, model TEXT, correction_factor REAL,
    created_at INTEGER, updated_at INTEGER, reasoning_effort TEXT,
    next_application_position INTEGER, permission_mode TEXT,
    platform_conversation_id TEXT, platform_conversation_scope TEXT
  );
  CREATE TABLE messages (
    id TEXT PRIMARY KEY, session_id TEXT, parent_id TEXT, role TEXT, content TEXT,
    token_count INTEGER, offloaded_path TEXT, created_at INTEGER, tool_name TEXT,
    application_position INTEGER
  );
`

export type CodaSqliteFixtureMessage = {
  role: 'user' | 'assistant' | 'tool'
  content: string
  applicationPosition?: number
}

export type CodaSqliteFixtureSession = {
  id: string
  title?: string | null
  projectDir?: string
  model?: string
  createdAt?: number
  updatedAt?: number
  messages: readonly CodaSqliteFixtureMessage[]
}

export const CODA_FIXTURE_EPOCH_MS = 1_740_000_000_000

/** Build a coda.db with the given sessions; positions default to insertion order. */
export function writeCodaSqliteDatabase(
  dbPath: string,
  sessions: readonly CodaSqliteFixtureSession[]
): void {
  const db = new SyncDatabase(dbPath)
  try {
    db.exec(CODA_SCHEMA)
    const insertSession = db.prepare(
      'INSERT INTO sessions (id, project_dir, title, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    const insertMessage = db.prepare(
      'INSERT INTO messages (id, session_id, role, content, created_at, application_position) VALUES (?, ?, ?, ?, ?, ?)'
    )
    for (const session of sessions) {
      const createdAt = session.createdAt ?? CODA_FIXTURE_EPOCH_MS
      const updatedAt = session.updatedAt ?? createdAt
      insertSession.run(
        session.id,
        session.projectDir ?? null,
        session.title ?? null,
        session.model ?? null,
        createdAt,
        updatedAt
      )
      session.messages.forEach((message, index) => {
        insertMessage.run(
          `${session.id}-msg-${index}`,
          session.id,
          message.role,
          message.content,
          createdAt + index,
          message.applicationPosition ?? index
        )
      })
    }
  } finally {
    db.close()
  }
}
