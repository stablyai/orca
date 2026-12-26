// What this computer keeps about asks from agents on servers it is paired to: whether a person lets
// each server's agents message agents here, the asks waiting for that choice or for admission, and
// which pairing it last announced itself under. The old per-agent allowances table is read once by
// the access migration so prior Always grants carry over; both legacy tables stay untouched for
// older builds.
// A server is known by its host key's fingerprint, which outlives a re-pair and no other server can
// claim; `environment_id` is only the pairing to reach it by, rewritten when it answers under another.
import type { OrchestrationDb } from '../orchestration-db'
import { PAIRED_SERVER_ASK_COLUMNS } from '../remote-row-column-lists'

export const PAIRED_SERVER_ASKS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS paired_server_introductions (
  server_key             TEXT NOT NULL,
  root_session           TEXT NOT NULL,
  bot_id                 TEXT NOT NULL,
  environment_id         TEXT NOT NULL,
  created_at             TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (server_key, root_session, bot_id)
);
CREATE INDEX IF NOT EXISTS idx_paired_server_introductions_environment
  ON paired_server_introductions(environment_id);
CREATE TABLE IF NOT EXISTS paired_server_allowances (
  server_key             TEXT NOT NULL,
  bot_id                 TEXT NOT NULL,
  environment_id         TEXT NOT NULL,
  -- 0 once a person removed it: the server stays known, so its next ask shows a card.
  always                 INTEGER NOT NULL DEFAULT 1,
  created_at             TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (server_key, bot_id)
);
CREATE INDEX IF NOT EXISTS idx_paired_server_allowances_environment
  ON paired_server_allowances(environment_id);
CREATE TABLE IF NOT EXISTS paired_server_access (
  server_key             TEXT PRIMARY KEY,
  environment_id         TEXT NOT NULL,
  -- 'dismissed': switch turned off (ask each time); no row also asks each time.
  state                  TEXT NOT NULL CHECK(state IN ('allowed', 'dismissed')),
  updated_at             TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_paired_server_access_environment
  ON paired_server_access(environment_id);
CREATE TABLE IF NOT EXISTS paired_server_asks (
  message_id             TEXT PRIMARY KEY,
  conversation_id        TEXT NOT NULL,
  server_key             TEXT NOT NULL,
  environment_id         TEXT NOT NULL,
  root_session           TEXT NOT NULL,
  bot_id                 TEXT NOT NULL,
  payload                TEXT NOT NULL,
  state                  TEXT NOT NULL CHECK(state IN ('card', 'admit')),
  created_at             TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_paired_server_asks_environment
  ON paired_server_asks(environment_id, state);
CREATE TABLE IF NOT EXISTS paired_server_announced (
  server_key              TEXT PRIMARY KEY,
  environment_id          TEXT NOT NULL,
  pairing_fingerprint     TEXT NOT NULL,
  server_seen_fingerprint TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS paired_server_access_migration (
  id                      INTEGER PRIMARY KEY CHECK(id = 1),
  migrated_at             TEXT NOT NULL DEFAULT (datetime('now'))
);
`

export type PairedServerAskRow = {
  message_id: string
  conversation_id: string
  server_key: string
  environment_id: string
  root_session: string
  bot_id: string
  payload: string
  state: 'card' | 'admit'
  created_at: string
}

const ROUTED_TABLES = ['paired_server_access', 'paired_server_asks'] as const

export type PairedServerAccessState = 'allowed' | 'dismissed'

export type PairedServerAccess = { state: PairedServerAccessState; environmentId: string }

/** A person's choice about one server: allowed (always allow), or dismissed/null (ask each time). */
export function getPairedServerAccess(
  db: OrchestrationDb,
  serverKey: string
): PairedServerAccess | null {
  const row = db.db
    .prepare('SELECT state, environment_id FROM paired_server_access WHERE server_key = ?')
    .get(serverKey)
  return row
    ? {
        state: row.state === 'allowed' ? 'allowed' : 'dismissed',
        environmentId: String(row.environment_id)
      }
    : null
}

export function setPairedServerAccess(
  db: OrchestrationDb,
  row: { serverKey: string; environmentId: string; state: PairedServerAccessState }
): void {
  db.db
    .prepare(
      `INSERT INTO paired_server_access (server_key, environment_id, state) VALUES (?, ?, ?)
       ON CONFLICT(server_key) DO UPDATE SET
         environment_id = excluded.environment_id,
         state = excluded.state,
         updated_at = datetime('now')`
    )
    .run(row.serverKey, row.environmentId, row.state)
}

/** Every server a person chose about, by the pairing that reaches it now. */
export function listPairedServerAccess(
  db: OrchestrationDb
): { serverKey: string; environmentId: string; state: PairedServerAccessState }[] {
  return db.db
    .prepare('SELECT server_key, environment_id, state FROM paired_server_access')
    .all()
    .map((row) => ({
      serverKey: String(row.server_key),
      environmentId: String(row.environment_id),
      state: row.state === 'allowed' ? 'allowed' : 'dismissed'
    }))
}

/** Inserts an ask once; a replayed pull finds it and changes nothing. */
export function holdPairedServerAsk(
  db: OrchestrationDb,
  row: Omit<PairedServerAskRow, 'created_at'>
): void {
  db.db
    .prepare(
      `INSERT OR IGNORE INTO paired_server_asks (
         message_id, conversation_id, server_key, environment_id, root_session, bot_id, payload, state
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      row.message_id,
      row.conversation_id,
      row.server_key,
      row.environment_id,
      row.root_session,
      row.bot_id,
      row.payload,
      row.state
    )
}

export function getPairedServerAsk(
  db: OrchestrationDb,
  messageId: string
): PairedServerAskRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit column projection matches PairedServerAskRow.
  return db.db
    .prepare(`SELECT ${PAIRED_SERVER_ASK_COLUMNS} FROM paired_server_asks WHERE message_id = ?`)
    .get(messageId) as PairedServerAskRow | undefined
}

export function listPairedServerAsks(
  db: OrchestrationDb,
  filter: { state: 'card' | 'admit'; environmentId?: string; serverKey?: string }
): PairedServerAskRow[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit column projection matches PairedServerAskRow.
  return db.db
    .prepare(
      `SELECT ${PAIRED_SERVER_ASK_COLUMNS} FROM paired_server_asks WHERE state = ?1 AND (?2 IS NULL OR environment_id = ?2)
         AND (?3 IS NULL OR server_key = ?3)
       ORDER BY created_at, rowid`
    )
    .all(
      filter.state,
      filter.environmentId ?? null,
      filter.serverKey ?? null
    ) as PairedServerAskRow[]
}

/** The server was allowed: every ask of it waiting behind its prompt is admitted. */
export function admitPairedServerCardsOf(db: OrchestrationDb, serverKey: string): void {
  db.db
    .prepare(
      `UPDATE paired_server_asks SET state = 'admit' WHERE server_key = ? AND state = 'card'`
    )
    .run(serverKey)
}

/** One waiting ask goes in, its server's switch untouched; false when it no longer waits. */
export function admitPairedServerCard(db: OrchestrationDb, messageId: string): boolean {
  return (
    db.db
      .prepare(
        `UPDATE paired_server_asks SET state = 'admit' WHERE message_id = ? AND state = 'card'`
      )
      .run(messageId).changes > 0
  )
}

/** Switch turned off: an undelivered auto-admitted ask returns to waiting behind a prompt. */
export function reholdPairedServerAsk(db: OrchestrationDb, messageId: string): boolean {
  return (
    db.db
      .prepare(
        `UPDATE paired_server_asks SET state = 'card' WHERE message_id = ? AND state = 'admit'`
      )
      .run(messageId).changes > 0
  )
}

export function dropPairedServerAsk(
  db: OrchestrationDb,
  messageId: string,
  onlyState?: 'card' | 'admit'
): boolean {
  return (
    db.db
      .prepare('DELETE FROM paired_server_asks WHERE message_id = ? AND (?2 IS NULL OR state = ?2)')
      .run(messageId, onlyState ?? null).changes > 0
  )
}

/** Every pairing this server's switch or waiting asks are kept under. */
export function serverRouteEnvironments(db: OrchestrationDb, serverKey: string): string[] {
  const ids = new Set<string>()
  for (const table of ROUTED_TABLES) {
    for (const row of db.db
      .prepare(`SELECT DISTINCT environment_id FROM ${table} WHERE server_key = ?`)
      .all(serverKey)) {
      ids.add(String(row.environment_id))
    }
  }
  return [...ids]
}

/** The pairing was removed: what it carried goes with it. The announced row stays, so a later
 *  pairing can still name the one it replaced. */
export function forgetServerRoute(db: OrchestrationDb, environmentId: string): void {
  for (const table of ROUTED_TABLES) {
    db.db.prepare(`DELETE FROM ${table} WHERE environment_id = ?`).run(environmentId)
  }
}

export type AnnouncedPairing = {
  environmentId: string
  pairingFingerprint: string
  serverSeenFingerprint: string
}

export function getAnnouncedPairing(
  db: OrchestrationDb,
  serverKey: string
): AnnouncedPairing | undefined {
  const sql =
    'SELECT environment_id, pairing_fingerprint, server_seen_fingerprint FROM paired_server_announced WHERE server_key = ?'
  const row = db.db.prepare(sql).get(serverKey)
  return row
    ? {
        environmentId: String(row.environment_id),
        pairingFingerprint: String(row.pairing_fingerprint),
        serverSeenFingerprint: String(row.server_seen_fingerprint)
      }
    : undefined
}

export function recordAnnouncedPairing(
  db: OrchestrationDb,
  serverKey: string,
  pairing: AnnouncedPairing
): void {
  db.db
    .prepare(
      `INSERT INTO paired_server_announced (
         server_key, environment_id, pairing_fingerprint, server_seen_fingerprint
       ) VALUES (?, ?, ?, ?)
       ON CONFLICT(server_key) DO UPDATE SET
         environment_id = excluded.environment_id,
         pairing_fingerprint = excluded.pairing_fingerprint,
         server_seen_fingerprint = excluded.server_seen_fingerprint`
    )
    .run(
      serverKey,
      pairing.environmentId,
      pairing.pairingFingerprint,
      pairing.serverSeenFingerprint
    )
}

/** Servers this computer has a reason to pull asks from: something routed by them, or a reply owed. */
export const PAIRED_SERVER_ASK_ENVIRONMENTS_SQL = `
SELECT environment_id FROM paired_server_access WHERE state = 'allowed'
UNION SELECT environment_id FROM paired_server_asks
UNION SELECT c.environment_id FROM peer_mail_conversations c
  JOIN federation_relay_items i ON i.dispatch_id = c.conversation_id
  WHERE c.role = 'peer' AND c.environment_id IS NOT NULL
    AND i.direction = 'to_home' AND i.acked_at IS NULL`

/** Replies to a server's agents this computer still owes it: only these need a connection dialed. */
export const PAIRED_SERVER_REPLIES_OWED_SQL = `
SELECT 1 FROM peer_mail_conversations c
  JOIN federation_relay_items i ON i.dispatch_id = c.conversation_id
  WHERE c.role = 'peer' AND c.environment_id = ?1 AND i.direction = 'to_home' AND i.acked_at IS NULL`

/** One server's arm of the pull loop's reason to run. */
export const PAIRED_SERVER_ASK_WANTS_SQL = `
SELECT 1 FROM paired_server_access WHERE environment_id = ?1 AND state = 'allowed'
UNION ALL
SELECT 1 FROM paired_server_asks WHERE environment_id = ?1
UNION ALL
${PAIRED_SERVER_REPLIES_OWED_SQL}`

/** Whether a server's loop pulls for asks: then it waits on the server's first status read. */
export function pairedServerAsksWanted(db: OrchestrationDb, environmentId: string): boolean {
  return db.db.prepare(`${PAIRED_SERVER_ASK_WANTS_SQL} LIMIT 1`).get(environmentId) !== undefined
}

// A server's one prompt shows on the agent its oldest waiting ask names; the rest wait behind it.
const PROMPT_ANCHORS_SQL = `
SELECT a.server_key, a.bot_id, a.message_id FROM paired_server_asks a
WHERE a.state = 'card' AND a.rowid = (
  SELECT a2.rowid FROM paired_server_asks a2
  WHERE a2.state = 'card' AND a2.server_key = a.server_key
  ORDER BY a2.created_at, a2.rowid
  LIMIT 1
)`

/** Each server's prompt: its oldest waiting ask, which names the agent that shows it. */
export function listPairedServerPrompts(db: OrchestrationDb): PairedServerAskRow[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit column projection matches PairedServerAskRow.
  return db.db
    .prepare(
      `SELECT ${PAIRED_SERVER_ASK_COLUMNS} FROM paired_server_asks WHERE message_id IN (SELECT message_id FROM (${PROMPT_ANCHORS_SQL}))
       ORDER BY created_at, rowid`
    )
    .all() as PairedServerAskRow[]
}

/** The agents showing a server's prompt now. */
export function listPairedServerPromptBotIds(db: OrchestrationDb): string[] {
  return db.db
    .prepare(`SELECT DISTINCT bot_id FROM (${PROMPT_ANCHORS_SQL})`)
    .all()
    .map((row) => String(row.bot_id))
}

/** Whether this agent shows a server's prompt. */
export function hasPairedServerCards(db: OrchestrationDb, botId: string): boolean {
  return (
    db.db.prepare(`SELECT 1 FROM (${PROMPT_ANCHORS_SQL}) WHERE bot_id = ? LIMIT 1`).get(botId) !==
    undefined
  )
}
