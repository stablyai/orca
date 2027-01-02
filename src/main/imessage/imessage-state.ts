import type { Source } from './messages-snapshot'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import SyncDatabase from '../sqlite/sync-database'
import type { IMessageConnection } from '#shared/connector-imessage-contract'
import { requireIMessageHost } from './imessage-switch'

export const DELIVERY_UNKNOWN = 3
export const WAIT_FOR_ACCESS = 2
export function isAccessPause(value: unknown) {
  return value === WAIT_FOR_ACCESS || value === 4 // Older builds stored interrupted checks separately.
}

export type SelfChat = Readonly<{
  address: string
  chatGuid: string
  accountId: string
  dedicatedAccount?: string
  destinations?: string[]
  botId?: string
}>

export function openIMessageState(userData: string): SyncDatabase {
  requireIMessageHost()
  const directory = join(userData, 'imessage')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  chmodSync(directory, 0o700)
  const path = join(directory, 'state.sqlite')
  closeSync(openSync(path, 'a', 0o600))
  chmodSync(path, 0o600)
  const db = new SyncDatabase(path, { timeout: 5000 })
  try {
    db.exec(`PRAGMA auto_vacuum = INCREMENTAL;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA journal_size_limit = 8388608;
    PRAGMA temp_store = MEMORY;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS connection (
      singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
      generation TEXT UNIQUE NOT NULL, secret BLOB NOT NULL, target TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS checkpoint (
      generation TEXT PRIMARY KEY REFERENCES connection(generation) ON DELETE CASCADE,
      file TEXT NOT NULL, baseline INTEGER NOT NULL, cursor INTEGER NOT NULL,
      connected INTEGER NOT NULL, paused INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS observed (
      key TEXT PRIMARY KEY, generation TEXT NOT NULL REFERENCES connection(generation) ON DELETE CASCADE,
      source_id INTEGER NOT NULL UNIQUE, created INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS missing_join (
      source_id INTEGER PRIMARY KEY, expires INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS observed_date ON observed(created);
    CREATE INDEX IF NOT EXISTS observed_generation ON observed(generation);
    CREATE TABLE IF NOT EXISTS send_budget (
      generation TEXT PRIMARY KEY REFERENCES connection(generation) ON DELETE CASCADE,
      used INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS request (
      key TEXT PRIMARY KEY REFERENCES observed(key) ON DELETE CASCADE,
      digest TEXT NOT NULL, direction INTEGER NOT NULL, created INTEGER NOT NULL, companion TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS companion_lookup ON request(digest,created) WHERE companion IS NULL;
    CREATE TABLE IF NOT EXISTS binding (
      generation TEXT PRIMARY KEY REFERENCES connection(generation) ON DELETE CASCADE,
      bot TEXT NOT NULL, owner TEXT NOT NULL, chat TEXT NOT NULL, account TEXT NOT NULL, dedicated TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS pending (
      key TEXT PRIMARY KEY REFERENCES request(key) ON DELETE CASCADE
    ) STRICT;
    CREATE TABLE IF NOT EXISTS pending_control (
      key TEXT PRIMARY KEY REFERENCES pending(key) ON DELETE CASCADE,
      stop INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS pending_stop_turn (
      key TEXT PRIMARY KEY REFERENCES pending(key) ON DELETE CASCADE,
      session_id TEXT NOT NULL, turn_id INTEGER
    ) STRICT;
    CREATE TABLE IF NOT EXISTS attempt (
      reply TEXT PRIMARY KEY, request TEXT REFERENCES request(key) ON DELETE SET NULL,
      digest TEXT NOT NULL, sent INTEGER NOT NULL, outgoing TEXT, incoming TEXT, outcome TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS attempt_request ON attempt(request);
    CREATE INDEX IF NOT EXISTS echo_lookup ON attempt(digest,sent);
    CREATE INDEX IF NOT EXISTS budget ON attempt(sent)`)
    migrateAttemptRequestNullable(db)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function transaction<T>(db: SyncDatabase, work: () => T): T {
  requireIMessageHost()
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    try {
      if (db.isTransaction) {
        db.exec('ROLLBACK')
      }
    } catch {
      // Preserve the original SQLite code for retry classification.
    }
    throw error
  }
}

function targetDigest(secret: Uint8Array, target: SelfChat): string {
  return createHmac('sha256', secret)
    .update(
      JSON.stringify([
        target.address,
        target.chatGuid,
        target.accountId,
        target.dedicatedAccount,
        target.botId
      ])
    )
    .digest('hex')
}

export function createConnection(db: SyncDatabase, target: SelfChat): IMessageConnection {
  requireIMessageHost()
  const generation = randomUUID()
  const secret = randomBytes(32)
  db.prepare('INSERT INTO connection VALUES (1, ?, ?, ?)').run(
    generation,
    secret,
    targetDigest(secret, target)
  )
  if (target.botId) {
    db.prepare('INSERT INTO binding VALUES (?,?,?,?,?,?)').run(
      generation,
      target.botId,
      target.address,
      target.chatGuid,
      target.accountId,
      target.dedicatedAccount ?? null
    )
  }
  return { source: 'imessage', generation }
}

export function connectionKey(
  db: SyncDatabase,
  connection: IMessageConnection,
  target: SelfChat
): Uint8Array {
  requireIMessageHost()
  const row = db
    .prepare('SELECT secret, target FROM connection WHERE generation = ?')
    .get(connection.generation)
  if (!(row?.secret instanceof Uint8Array) || row.target !== targetDigest(row.secret, target)) {
    throw new Error('IMESSAGE_CONNECTION_CHANGED')
  }
  return row.secret
}

export function disconnect(
  state: SyncDatabase,
  connection: IMessageConnection,
  target: SelfChat
): void {
  transaction(state, () => {
    connectionKey(state, connection, target)
    state.exec('DELETE FROM missing_join; DELETE FROM attempt')
    state.prepare('DELETE FROM connection WHERE generation=?').run(connection.generation)
  })
}

function migrateAttemptRequestNullable(db: SyncDatabase): void {
  const columns = db.prepare('PRAGMA table_info(attempt)').all()
  const requestCol = columns.find((col) => col.name === 'request')
  if (requestCol?.notnull === 1) {
    transaction(db, () => {
      db.exec(`CREATE TABLE attempt_v2 (
      reply TEXT PRIMARY KEY, request TEXT REFERENCES request(key) ON DELETE SET NULL,
      digest TEXT NOT NULL, sent INTEGER NOT NULL, outgoing TEXT, incoming TEXT, outcome TEXT
    ) STRICT;
    INSERT INTO attempt_v2 (reply, request, digest, sent, outgoing, incoming)
      SELECT reply, request, digest, sent, outgoing, incoming FROM attempt;
    DROP TABLE attempt;
    ALTER TABLE attempt_v2 RENAME TO attempt;
    CREATE INDEX IF NOT EXISTS attempt_request ON attempt(request);
    CREATE INDEX IF NOT EXISTS echo_lookup ON attempt(digest,sent);
    CREATE INDEX IF NOT EXISTS budget ON attempt(sent)`)
    })
    return
  }
  if (!columns.some((col) => col.name === 'outcome')) {
    db.exec('ALTER TABLE attempt ADD COLUMN outcome TEXT')
  }
}

export function reconcileCursor(
  state: SyncDatabase,
  source: Source,
  saved: { cursor: number; baseline: number; file: unknown },
  earliest: bigint,
  connected: bigint
) {
  if (source.file === saved.file && source.high >= saved.cursor) {
    return saved
  }
  const { db, file } = source
  let cursor: number
  if (file !== saved.file) {
    state.exec('DELETE FROM missing_join')
    // Row numbers belong to one file. Seek to the first recoverable timestamp in its replacement.
    const first = db
      .prepare('SELECT min(ROWID) AS id FROM message WHERE date>=? AND (date>? OR ROWID>?)')
      .get(earliest, connected, saved.baseline)?.id
    cursor = typeof first === 'number' ? first - 1 : source.high
  } else {
    cursor = Number(
      db.prepare('SELECT max(ROWID) AS id FROM message WHERE ROWID<=?').get(saved.cursor)?.id ?? 0
    )
  }
  const baseline = file === saved.file ? Math.min(saved.baseline, cursor) : cursor
  state.prepare('UPDATE checkpoint SET file=?, baseline=?, cursor=?').run(file, baseline, cursor)
  return { cursor, baseline }
}
