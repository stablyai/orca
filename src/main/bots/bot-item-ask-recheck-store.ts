// The re-check wakes Orca meant and sent, kept beside the items: a side table, not a migration step, so
// older builds keep writing the file. A row is written before its mail (pending), marked once the mail
// is in (sent), taken once a turn read it, and retired when its ask closed before the bot took it:
// retiring first, so a crash between dropping the mail and the mark never reads as taken. Outcomes
// only move forward. A Stale ask is skipped for good.
import type SyncDatabase from '../sqlite/sync-database'
import { integer, optionalInteger, text } from './bot-items-rows'

export type BotItemAskRecheckOutcome =
  | 'pending'
  | 'sent'
  | 'taken'
  | 'retiring'
  | 'retired'
  | 'skipped_stale'

/** Where each outcome may be reached from: nothing leaves taken, retired or skipped_stale. */
const OUTCOME_FROM = {
  sent: ['pending'],
  taken: ['sent'],
  retiring: ['pending', 'sent'],
  retired: ['pending', 'sent', 'retiring']
} as const

export type BotItemAskRecheckRow = {
  ask: number
  uid: string
  /** Null for an intent whose item is gone. */
  ownerBotId: string | null
  outcome: 'pending' | 'sent' | 'retiring'
  messageId: string | null
  sessionId: string | null
  at: number
}

/** Makes the table on a file this build may write; false when the disk refuses. */
export function ensureAskRechecks(db: SyncDatabase): boolean {
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS item_ask_rechecks (
      ask_event INTEGER PRIMARY KEY,
      item_uid TEXT NOT NULL,
      outcome TEXT NOT NULL
        CHECK(outcome IN ('pending','sent','taken','retiring','retired','skipped_stale')),
      message_id TEXT,
      session_id TEXT,
      at INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_item_ask_rechecks_mailed ON item_ask_rechecks(at)
      WHERE message_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_item_ask_rechecks_open ON item_ask_rechecks(item_uid)
      WHERE outcome IN ('pending','sent','retiring');`)
    return true
  } catch (error) {
    console.warn('[bots] items: question re-checks are off this run', error)
    return false
  }
}

export function hasAskRechecks(db: SyncDatabase): boolean {
  return Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'item_ask_rechecks'")
      .get()
  )
}

export function askRecheckRecorded(db: SyncDatabase, ask: number): boolean {
  return Boolean(db.prepare('SELECT 1 FROM item_ask_rechecks WHERE ask_event = ?').get(ask))
}

/** A wake about to be mailed, recorded first; false when this ask already has one. */
export function beginAskRecheck(
  db: SyncDatabase,
  row: { ask: number; uid: string; messageId: string; sessionId: string; at: number }
): boolean {
  const result = db
    .prepare(
      `INSERT INTO item_ask_rechecks (ask_event, item_uid, outcome, message_id, session_id, at)
       VALUES (?, ?, 'pending', ?, ?, ?) ON CONFLICT(ask_event) DO NOTHING`
    )
    .run(row.ask, row.uid, row.messageId, row.sessionId, row.at)
  return Number(result.changes) > 0
}

/** Moves a wake forward; false when it is not where `outcome` may come from (already further on). */
export function settleAskRecheck(
  db: SyncDatabase,
  ask: number,
  outcome: keyof typeof OUTCOME_FROM
): boolean {
  const result = db
    .prepare(
      `UPDATE item_ask_rechecks SET outcome = ?
       WHERE ask_event = ? AND outcome IN (SELECT value FROM json_each(?))`
    )
    .run(outcome, ask, JSON.stringify(OUTCOME_FROM[outcome]))
  return Number(result.changes) > 0
}

export function skipStaleAskRecheck(db: SyncDatabase, ask: number, uid: string, at: number): void {
  db.prepare(
    `INSERT INTO item_ask_rechecks (ask_event, item_uid, outcome, at)
     VALUES (?, ?, 'skipped_stale', ?) ON CONFLICT(ask_event) DO NOTHING`
  ).run(ask, uid, at)
}

/** Wakes mailed since `at`, retired ones too: what the pacing window counts. */
export function askRechecksMailedSince(db: SyncDatabase, at: number): number {
  const row = db
    .prepare(
      'SELECT COUNT(*) AS count FROM item_ask_rechecks WHERE message_id IS NOT NULL AND at > ?'
    )
    .get(at)
  return row ? integer(row, 'count') : 0
}

/** Pending, sent and retiring wakes, of these items (or all), after `afterAsk` up to `limit` in ask
 *  order: what a reconcile checks. An intent whose item is gone comes with no owner. */
export function openAskRechecks(
  db: SyncDatabase,
  uids: readonly string[] | null,
  afterAsk = 0,
  limit = -1
): BotItemAskRecheckRow[] {
  const rows = db
    .prepare(
      `SELECT r.*, i.owner_bot_id FROM item_ask_rechecks r LEFT JOIN items i ON i.uid = r.item_uid
       WHERE r.outcome IN ('pending','sent','retiring') AND r.ask_event > ?
         AND (? IS NULL OR r.item_uid IN (SELECT value FROM json_each(?)))
       ORDER BY r.ask_event LIMIT ?`
    )
    .all(afterAsk, uids === null ? null : 1, JSON.stringify(uids ?? []), limit)
  return rows.map((row) => ({
    ask: integer(row, 'ask_event'),
    uid: text(row, 'item_uid'),
    ownerBotId: typeof row.owner_bot_id === 'string' ? row.owner_bot_id : null,
    outcome: openOutcomeOf(text(row, 'outcome')),
    messageId: typeof row.message_id === 'string' ? row.message_id : null,
    sessionId: typeof row.session_id === 'string' ? row.session_id : null,
    at: optionalInteger(row, 'at') ?? 0
  }))
}

function openOutcomeOf(outcome: string): BotItemAskRecheckRow['outcome'] {
  return outcome === 'pending' || outcome === 'retiring' ? outcome : 'sent'
}

/** The withdraw rate's parts: wakes sent, how many of those asks the bot then withdrew, and apart
 *  from them, wakes retired before any turn took them and asks skipped as Stale. */
export function askRecheckOutcomes(db: SyncDatabase): {
  sent: number
  withdrawn: number
  retired: number
  skippedStale: number
} {
  const count = (sql: string) => {
    const row = db.prepare(sql).get()
    return row ? integer(row, 'count') : 0
  }
  return {
    sent: count(
      "SELECT COUNT(*) AS count FROM item_ask_rechecks WHERE outcome IN ('sent','taken')"
    ),
    withdrawn: count(
      `SELECT COUNT(*) AS count FROM item_ask_rechecks r WHERE r.outcome IN ('sent','taken')
         AND EXISTS (
         SELECT 1 FROM item_events e WHERE e.item_uid = r.item_uid AND e.kind = 'status'
           AND json_extract(e.data, '$.cause') = 'withdrawn'
           AND json_extract(e.data, '$.ask') = r.ask_event)`
    ),
    retired: count(
      "SELECT COUNT(*) AS count FROM item_ask_rechecks WHERE outcome IN ('retiring','retired')"
    ),
    skippedStale: count(
      "SELECT COUNT(*) AS count FROM item_ask_rechecks WHERE outcome = 'skipped_stale'"
    )
  }
}
