import type Database from '../../../sqlite/sync-database'
import { runJournalTransaction } from './journal-database'

const PAGE = 256
const KEY = ['session_id', 'epoch', 'item_id']
const POSITION = ['epoch', 'sequence', 'sequence_index', 'ordinal', 'rowid']
const ORDER = ['sequence', 'sequence_index', 'ordinal']
const COLUMNS = [...KEY, ...ORDER, 'owner_fence']
const ELIGIBLE = `items.hidden=0 AND items.prompt=1 AND NOT EXISTS (
  SELECT 1 FROM journal_submission_attempts AS a INDEXED BY journal_submission_item
  WHERE a.session_id=items.session_id AND a.epoch=items.epoch AND a.item_id=items.item_id
    AND a.current=1 AND (a.dispatch_state<>'accepted' OR a.queued<>0)
)`
const INSERT = `INSERT INTO journal_delivered_prompts(${COLUMNS.join(',')})
  SELECT ${COLUMNS.map((name) => `items.${name}`).join(',')} FROM journal_items AS items`

function matches(alias: string): string {
  return KEY.map((name) => `${name}=${alias}.${name}`).join(' AND ')
}

function remove(alias: string, when = '1'): string {
  return `DELETE FROM journal_delivered_prompts WHERE (${when}) AND ${matches(alias)};`
}

function refresh(alias: string): string {
  return `${remove(alias)}
    ${INSERT} WHERE ${matches(alias)} AND ${ELIGIBLE};`
}

function changed(columns: readonly string[]): string {
  return columns.map((name) => `old.${name} IS NOT new.${name}`).join(' OR ')
}

const visible = (alias: string): string => `${alias}.prompt=1 AND ${alias}.hidden=0`
const ITEM_FIELDS = [...COLUMNS, 'hidden', 'prompt']
const ATTEMPT_FIELDS = [...KEY, 'current', 'dispatch_state', 'queued']

/** Triggers keep the derived index coherent even when an older writer opens the same database. */
export function ensureJournalPromptEligibility(db: Database.Database): void {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='journal_prompt_backfill'").get()) {
    return
  }
  runJournalTransaction(db, () =>
    db.exec(`
      CREATE TABLE IF NOT EXISTS journal_delivered_prompts (
        session_id TEXT NOT NULL, epoch TEXT NOT NULL, item_id TEXT NOT NULL,
        sequence INTEGER NOT NULL, sequence_index INTEGER NOT NULL, ordinal INTEGER NOT NULL,
        owner_fence INTEGER NOT NULL, PRIMARY KEY(session_id,epoch,item_id)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS journal_delivered_prompt_position
        ON journal_delivered_prompts(session_id,epoch,sequence,sequence_index,ordinal);
      CREATE TABLE IF NOT EXISTS journal_prompt_backfill (
        session_id TEXT PRIMARY KEY, done INTEGER NOT NULL,
        epoch TEXT, sequence INTEGER, sequence_index INTEGER, ordinal INTEGER, rowid INTEGER
      ) WITHOUT ROWID;
      INSERT OR IGNORE INTO journal_prompt_backfill(session_id,done)
        SELECT '',1 WHERE NOT EXISTS (
          SELECT 1 FROM journal_items INDEXED BY journal_items_status_prompt WHERE hidden=0 AND prompt=1
        );
      CREATE TRIGGER IF NOT EXISTS journal_prompt_item_insert AFTER INSERT ON journal_items
        WHEN ${visible('new')} BEGIN ${refresh('new')} END;
      CREATE TRIGGER IF NOT EXISTS journal_prompt_item_update AFTER UPDATE OF ${ITEM_FIELDS.join(',')} ON journal_items
        WHEN ((${visible('old')}) OR (${visible('new')})) AND (${changed(ITEM_FIELDS)})
        BEGIN ${remove('old', changed(KEY))} ${refresh('new')} END;
      CREATE TRIGGER IF NOT EXISTS journal_prompt_item_delete AFTER DELETE ON journal_items
        WHEN ${visible('old')} BEGIN ${remove('old')} END;
      CREATE TRIGGER IF NOT EXISTS journal_prompt_attempt_insert AFTER INSERT ON journal_submission_attempts
        WHEN new.current=1 BEGIN ${refresh('new')} END;
      CREATE TRIGGER IF NOT EXISTS journal_prompt_attempt_update AFTER UPDATE OF ${ATTEMPT_FIELDS.join(',')} ON journal_submission_attempts
        WHEN (old.current=1 OR new.current=1) AND (${changed(ATTEMPT_FIELDS)})
        BEGIN
          ${remove('old', changed(KEY))}
          ${INSERT} WHERE ${matches('old')} AND (${changed(KEY)}) AND ${ELIGIBLE};
          ${refresh('new')}
        END;
      CREATE TRIGGER IF NOT EXISTS journal_prompt_attempt_delete AFTER DELETE ON journal_submission_attempts
        WHEN old.current=1 BEGIN ${refresh('old')} END;
      CREATE TRIGGER IF NOT EXISTS journal_prompt_backfill_discard AFTER DELETE ON journal_chat_state
        BEGIN DELETE FROM journal_prompt_backfill WHERE session_id=old.session_id; END;
    `)
  )
}

export function journalPromptEligibilityReady(db: Database.Database, sessionId: string): boolean {
  return (
    db
      .prepare(`SELECT 1 FROM journal_prompt_backfill
    WHERE session_id IN ('',?) AND done=1 LIMIT 1`)
      .get(sessionId) !== undefined
  )
}

/** Migrate only the requested chat, one metadata-only writer page at a time. */
export function backfillJournalPromptEligibility(
  db: Database.Database,
  sessionId: string
): { kind: 'prompt-eligibility-page'; more: boolean } {
  const kind = 'prompt-eligibility-page'
  if (journalPromptEligibilityReady(db, sessionId)) {
    return { kind, more: false }
  }
  const position = POSITION.join(',')
  const params = POSITION.map(() => '?').join(',')
  const cursor = db
    .prepare(`SELECT ${position} FROM journal_prompt_backfill WHERE session_id=?`)
    .get(sessionId)
  const range = cursor ? `AND (${position})>(${params})` : ''
  const after = cursor ? POSITION.map((name) => cursor[name]) : []
  const rows = db
    .prepare(`SELECT ${position} FROM journal_items INDEXED BY journal_items_status_prompt
    WHERE session_id=? AND hidden=0 AND prompt=1 ${range}
    ORDER BY ${position} LIMIT ?`)
    .all(sessionId, ...after, PAGE)
  const last = rows.at(-1)
  const more = rows.length === PAGE
  const through = last ? POSITION.map((name) => last[name]) : after
  if (last) {
    db.prepare(`${INSERT} INDEXED BY journal_items_status_prompt
      WHERE session_id=? ${range} AND (${position})<=(${params}) AND ${ELIGIBLE}
      ON CONFLICT(session_id,epoch,item_id) DO NOTHING`).run(sessionId, ...after, ...through)
  }
  db.prepare(`INSERT INTO journal_prompt_backfill(session_id,done,${position}) VALUES(?,?,${params})
    ON CONFLICT(session_id) DO UPDATE SET done=excluded.done,
      ${POSITION.map((name) => `${name}=excluded.${name}`).join(',')}`).run(
    sessionId,
    Number(!more),
    ...(through.length ? through : POSITION.map(() => null))
  )
  return { kind, more }
}
