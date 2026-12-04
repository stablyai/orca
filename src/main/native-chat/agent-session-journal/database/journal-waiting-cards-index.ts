import type Database from '../../../sqlite/sync-database'
import { runJournalTransaction } from './journal-database'

const PAGE = 256
const waitingTableByDb = new WeakMap<Database.Database, boolean>()

const HELD_SQL = (alias: string) =>
  `CASE WHEN json_valid(${alias}.payload_json) AND json_type(${alias}.payload_json,'$.holdReason')='text' THEN 1 ELSE 0 END`

// Conservative on >1,000-deep JSON (json_valid=0 -> mail=1, held=0) so JS fallback never misses an eligible card.
const MAIL_SQL = (alias: string) =>
  `CASE WHEN NOT json_valid(${alias}.payload_json) OR (json_extract(${alias}.payload_json,'$.body.from.kind')='agent' AND json_extract(${alias}.payload_json,'$.body.from.orchestration.message')='mail-notice') THEN 1 ELSE 0 END`

export function resetJournalWaitingIndexCache(db: Database.Database): void {
  waitingTableByDb.delete(db)
}

function hasJournalWaitingTable(db: Database.Database): boolean {
  if (waitingTableByDb.get(db) === true) {
    return true
  }
  const has = Boolean(
    db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='journal_waiting_cards_backfill'"
      )
      .get()
  )
  if (has) {
    waitingTableByDb.set(db, true)
  }
  return has
}

/** Side index over waiting cards keyed by (held, mail) for O(1) unheld/mail lookups without startup table scans. */
export function ensureJournalWaitingCards(db: Database.Database): void {
  if (hasJournalWaitingTable(db)) {
    return
  }
  const oldHeld = HELD_SQL('old')
  const newHeld = HELD_SQL('new')
  const oldMail = MAIL_SQL('old')
  const newMail = MAIL_SQL('new')
  runJournalTransaction(db, () =>
    db.exec(`
      CREATE TABLE IF NOT EXISTS journal_waiting_cards (
        session_id TEXT NOT NULL, epoch TEXT NOT NULL, held INTEGER NOT NULL DEFAULT 0,
        mail INTEGER NOT NULL DEFAULT 0, position REAL NOT NULL, message_id TEXT NOT NULL,
        PRIMARY KEY(session_id, epoch, held, position, message_id)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS journal_waiting_cards_mail
        ON journal_waiting_cards(session_id, epoch, held, mail, position, message_id)
        WHERE held=0 AND mail=1;
      CREATE TABLE IF NOT EXISTS journal_waiting_cards_backfill (
        session_id TEXT PRIMARY KEY, done INTEGER NOT NULL,
        epoch TEXT, position REAL, message_id TEXT
      ) WITHOUT ROWID;
      INSERT OR IGNORE INTO journal_waiting_cards_backfill(session_id, done)
        SELECT '', 1 WHERE NOT EXISTS (
          SELECT 1 FROM journal_queue_cards INDEXED BY journal_queue_order
          WHERE state IN ('waiting', 'returned') LIMIT 1
        );
      CREATE TRIGGER IF NOT EXISTS journal_waiting_card_insert
        AFTER INSERT ON journal_queue_cards WHEN new.state='waiting'
        BEGIN
          INSERT OR REPLACE INTO journal_waiting_cards(session_id, epoch, held, mail, position, message_id)
          VALUES (new.session_id, new.epoch, ${newHeld}, ${newMail}, new.position, new.message_id);
        END;
      CREATE TRIGGER IF NOT EXISTS journal_waiting_card_update
        AFTER UPDATE OF state, position, epoch, payload_json ON journal_queue_cards
        WHEN (old.state='waiting' OR new.state='waiting')
          AND (old.state IS NOT new.state OR old.position IS NOT new.position OR old.epoch IS NOT new.epoch
            OR (${oldHeld}) IS NOT (${newHeld}) OR (${oldMail}) IS NOT (${newMail}))
        BEGIN
          DELETE FROM journal_waiting_cards
            WHERE old.state='waiting' AND session_id=old.session_id AND epoch=old.epoch
              AND held=(${oldHeld}) AND position=old.position AND message_id=old.message_id;
          INSERT OR REPLACE INTO journal_waiting_cards(session_id, epoch, held, mail, position, message_id)
            SELECT new.session_id, new.epoch, ${newHeld}, ${newMail}, new.position, new.message_id
            WHERE new.state='waiting';
        END;
      CREATE TRIGGER IF NOT EXISTS journal_waiting_card_delete
        AFTER DELETE ON journal_queue_cards WHEN old.state='waiting'
        BEGIN
          DELETE FROM journal_waiting_cards
            WHERE session_id=old.session_id AND epoch=old.epoch
              AND held=(${oldHeld}) AND position=old.position AND message_id=old.message_id;
        END;
      CREATE TRIGGER IF NOT EXISTS journal_waiting_backfill_discard
        AFTER DELETE ON journal_chat_state
        BEGIN DELETE FROM journal_waiting_cards_backfill WHERE session_id=old.session_id; END;
    `)
  )
  waitingTableByDb.set(db, true)
}

export type JournalWaitingCardsCoverage =
  | { kind: 'full' }
  | { kind: 'prefix'; position: number; messageId: string }
  | { kind: 'none' }

export function journalWaitingCardsCoverage(
  db: Database.Database,
  sessionId: string,
  epoch: string
): JournalWaitingCardsCoverage {
  if (!hasJournalWaitingTable(db)) {
    return { kind: 'none' }
  }
  const rows = db
    .prepare(
      `SELECT session_id,done,epoch,position,message_id
       FROM journal_waiting_cards_backfill WHERE session_id IN ('',?)`
    )
    .all(sessionId)
  let prefix: { position: number; messageId: string } | null = null
  for (const row of rows) {
    const id = String(row.session_id)
    const done = Number(row.done) === 1
    if ((id === '' && done) || (id === sessionId && String(row.epoch ?? '') === epoch && done)) {
      return { kind: 'full' }
    }
    if (
      id === sessionId &&
      String(row.epoch ?? '') === epoch &&
      row.position !== null &&
      row.position !== undefined &&
      typeof row.message_id === 'string'
    ) {
      prefix = { position: Number(row.position), messageId: row.message_id }
    }
  }
  return prefix ? { kind: 'prefix', ...prefix } : { kind: 'none' }
}

export function journalWaitingCardsReady(
  db: Database.Database,
  sessionId: string,
  epoch: string
): boolean {
  return journalWaitingCardsCoverage(db, sessionId, epoch).kind === 'full'
}

/** Migrate one chat's live-epoch waiting cards in bounded 256-row pages over journal_queue_order, never blocking startup. */
export function backfillJournalWaitingCards(
  db: Database.Database,
  sessionId: string
): { kind: 'waiting-cards-page'; more: boolean } {
  const kind = 'waiting-cards-page'
  if (!hasJournalWaitingTable(db)) {
    return { kind, more: false }
  }
  const runPage = (): { kind: 'waiting-cards-page'; more: boolean } => {
    const head = db
      .prepare('SELECT epoch FROM journal_chat_state WHERE session_id=? AND epoch IS NOT NULL')
      .get(sessionId)
    if (!head) {
      return { kind, more: false }
    }
    const epoch = String(head.epoch)
    const coverage = journalWaitingCardsCoverage(db, sessionId, epoch)
    if (coverage.kind === 'full') {
      return { kind, more: false }
    }
    const after = coverage.kind === 'prefix' ? [coverage.position, coverage.messageId] : []
    const rows = db
      .prepare(`SELECT position,message_id,state,
          CASE WHEN state='waiting' THEN ${HELD_SQL('card')} ELSE 0 END AS held,
          CASE WHEN state='waiting' THEN ${MAIL_SQL('card')} ELSE 0 END AS mail
        FROM journal_queue_cards AS card INDEXED BY journal_queue_order
        WHERE session_id=? AND epoch=? AND state IN ('waiting','returned')
          ${coverage.kind === 'prefix' ? 'AND (position,message_id)>(?,?)' : ''}
        ORDER BY position,message_id LIMIT ?`)
      .all(sessionId, epoch, ...after, PAGE)
    const insert = db.prepare(
      `INSERT OR IGNORE INTO journal_waiting_cards(session_id,epoch,held,mail,position,message_id) VALUES(?,?,?,?,?,?)`
    )
    for (const row of rows) {
      if (row.state === 'waiting') {
        insert.run(sessionId, epoch, row.held, row.mail, row.position, row.message_id)
      }
    }
    const last = rows.at(-1)
    const more = rows.length === PAGE
    const throughPos = last ? Number(last.position) : (after[0] ?? null)
    const throughId = last ? String(last.message_id) : (after[1] ?? null)
    db.prepare(`INSERT INTO journal_waiting_cards_backfill(session_id,done,epoch,position,message_id) VALUES(?,?,?,?,?)
      ON CONFLICT(session_id) DO UPDATE SET done=excluded.done,
        epoch=excluded.epoch,position=excluded.position,message_id=excluded.message_id`).run(
      sessionId,
      Number(!more),
      epoch,
      throughPos,
      throughId
    )
    return { kind, more }
  }
  return db.isTransaction ? runPage() : runJournalTransaction(db, runPage)
}
