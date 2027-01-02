import SyncDatabase from '../../../../sqlite/sync-database'
import { openDevinSessionsFixture } from '../../devin/session-scanner-devin-sqlite.test-fixture'
import { handleOpenCodeSqliteRequest } from './session-scanner-opencode-sqlite-dispatch'
import type {
  OpenCodeSqliteListValue,
  SqliteReaderAgent
} from './session-scanner-opencode-sqlite-worker-protocol'

type OpenCodeSeedRow = { id: string; timeUpdated: number; directory?: string }
type ListDispatchArgs = {
  dbPaths: readonly string[]
  limit?: number | null
  agent?: SqliteReaderAgent
  scopePaths?: readonly string[]
}

export function seedOpenCodeStore(
  dbPath: string,
  options: { v1?: readonly OpenCodeSeedRow[]; v2?: readonly OpenCodeSeedRow[]; wal?: boolean }
): void {
  const db = new SyncDatabase(dbPath)
  try {
    if (options.wal) {
      db.exec('PRAGMA journal_mode = WAL')
    }
    const seedTable = (table: 'session' | 'session_v2', rows: readonly OpenCodeSeedRow[]) => {
      db.exec(
        `CREATE TABLE ${table} (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER)`
      )
      const insert = db.prepare(`INSERT INTO ${table} VALUES (?, NULL, ?, ?, ?, NULL)`)
      for (const row of rows) {
        insert.run(row.id, row.directory ?? '/repo/a', row.timeUpdated, row.timeUpdated)
      }
    }
    if (options.v1) {
      seedTable('session', options.v1)
    }
    if (options.v2) {
      seedTable('session_v2', options.v2)
    }
  } finally {
    db.close()
  }
}

export function seedHermesStore(dbPath: string, count = 1): void {
  const db = new SyncDatabase(dbPath)
  try {
    db.exec(
      `CREATE TABLE sessions (id TEXT PRIMARY KEY, parent_session_id TEXT, started_at REAL NOT NULL, last_activity_at REAL, cwd TEXT);
       CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, timestamp REAL NOT NULL);`
    )
    const insertSession = db.prepare('INSERT INTO sessions VALUES (?, NULL, ?, ?, ?)')
    const insertMessage = db.prepare(
      'INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)'
    )
    for (let i = 0; i < count; i += 1) {
      insertSession.run(`hermes-${i + 1}`, 1767225600 + i, 1767225660 + i, '/repo/hermes')
      insertMessage.run(`hermes-${i + 1}`, 'user', 'hello', 1767225660 + i)
    }
  } finally {
    db.close()
  }
}

export function seedDevinStore(dbPath: string, count = 1): void {
  const db = openDevinSessionsFixture(dbPath)
  try {
    const insertSession = db.prepare(
      `INSERT INTO sessions (id, working_directory, backend_type, model, agent_mode, created_at, last_activity_at, title, main_chain_id, hidden)
       VALUES (?, '/repo/devin', 'cloud', 'devin-model', 'smart', ?, ?, 'Devin chat', 1, 0)`
    )
    const insertNode = db.prepare(
      `INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at)
       VALUES (?, 1, NULL, '{"role":"user","content":"hi","metadata":{"is_user_input":true}}', ?)`
    )
    for (let i = 0; i < count; i += 1) {
      insertSession.run(`devin-${i + 1}`, 1767225600 + i, 1767225660 + i)
      insertNode.run(`devin-${i + 1}`, 1767225620 + i)
    }
  } finally {
    db.close()
  }
}

export async function listViaDispatch(args: ListDispatchArgs): Promise<OpenCodeSqliteListValue> {
  const response = await handleOpenCodeSqliteRequest({
    id: 1,
    kind: 'list',
    dbPaths: args.dbPaths,
    limit: args.limit ?? null,
    ...(args.agent ? { agent: args.agent } : {}),
    ...(args.scopePaths ? { scopePaths: args.scopePaths } : {})
  })
  if (!response.ok) {
    throw new Error(response.error)
  }
  const { value } = response
  if (
    typeof value !== 'object' ||
    value === null ||
    !('candidates' in value) ||
    !Array.isArray(value.candidates) ||
    !('issues' in value) ||
    !Array.isArray(value.issues)
  ) {
    throw new Error('Expected OpenCode SQLite list response')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verified above to match OpenCodeSqliteListValue.
  return value as OpenCodeSqliteListValue
}

export async function listPaths(args: ListDispatchArgs): Promise<string[]> {
  return (await listViaDispatch(args)).candidates.map((candidate) => candidate.file.path)
}

export async function storedIdsViaDispatch(
  dbPath: string,
  sessionIds: readonly string[]
): Promise<string[]> {
  const response = await handleOpenCodeSqliteRequest({
    id: 2,
    kind: 'stored-session-ids',
    dbPath,
    sessionIds
  })
  if (
    !response.ok ||
    !Array.isArray(response.value) ||
    !response.value.every((item): item is string => typeof item === 'string')
  ) {
    throw new Error('Expected stored-session-ids string[] response')
  }
  return response.value
}
