import type { Source } from './messages-snapshot'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { IMessageConnection } from '../../shared/connector-imessage-contract'
import { requireIMessageHost } from './imessage-switch'

export const DELIVERY_UNKNOWN = 3
export const INTERRUPTED = 4

export type SelfChat = Readonly<{
  address: string
  chatGuid: string
  accountId: string
  dedicatedAccount?: string
  botId?: string
}>

export function openIMessageState(userData: string): DatabaseSync {
  requireIMessageHost()
  const directory = join(userData, 'imessage')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  chmodSync(directory, 0o700)
  const path = join(directory, 'state.sqlite')
  closeSync(openSync(path, 'a', 0o600))
  chmodSync(path, 0o600)
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true })
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS connection (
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
    CREATE TABLE IF NOT EXISTS attempt (
      reply TEXT PRIMARY KEY, request TEXT NOT NULL REFERENCES request(key) ON DELETE CASCADE,
      digest TEXT NOT NULL, sent INTEGER NOT NULL, outgoing TEXT, incoming TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS echo_lookup ON attempt(digest,sent);
    CREATE INDEX IF NOT EXISTS budget ON attempt(sent)`)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function transaction<T>(db: DatabaseSync, work: () => T): T {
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

export function createConnection(db: DatabaseSync, target: SelfChat): IMessageConnection {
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
  db: DatabaseSync,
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
  state: DatabaseSync,
  connection: IMessageConnection,
  target: SelfChat
): void {
  transaction(state, () => {
    connectionKey(state, connection, target)
    state.exec('DELETE FROM missing_join')
    state.prepare('DELETE FROM connection WHERE generation=?').run(connection.generation)
  })
}

export function resumeCheckpoint(
  state: DatabaseSync,
  generation: string,
  { db, high, file }: Source,
  now: number
) {
  const saved = state
    .prepare('SELECT * FROM checkpoint WHERE generation=? AND paused<>0')
    .get(generation)
  if (typeof saved?.cursor !== 'number') {
    throw new Error('IMESSAGE_CONNECTION_CHANGED')
  }
  const cursor = Number(
    db.prepare('SELECT max(ROWID) AS id FROM message WHERE ROWID<=?').get(saved.cursor)?.id ?? 0
  )
  const replaced = saved.file !== file
  if (replaced || cursor < saved.cursor || saved.paused === INTERRUPTED) {
    // Reused row IDs must not suppress new GUIDs. Keep old keys for the reply ledger.
    state
      .prepare(
        'UPDATE observed SET source_id=-rowid WHERE source_id>? AND key NOT IN (SELECT key FROM pending)'
      )
      .run(replaced ? 0 : cursor)
    state
      .prepare(
        'UPDATE checkpoint SET file=?, baseline=min(baseline,?), cursor=?, paused=0 WHERE generation=?'
      )
      .run(file, cursor, cursor, generation)
  } else {
    state.exec('DELETE FROM missing_join; DELETE FROM pending')
    state
      .prepare(
        'UPDATE checkpoint SET baseline=?, cursor=?, connected=?, paused=0 WHERE generation=?'
      )
      .run(high, high, now, generation)
  }
}
