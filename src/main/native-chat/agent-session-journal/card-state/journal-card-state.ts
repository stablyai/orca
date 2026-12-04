import type Database from '../../../sqlite/sync-database'
import type { JournalSqlDatabase } from '../database/journal-sql-database'

// A chat's card edits (design: native ```orca-ui cards): one row per surface, the data model the
// person left it at and the agent message count it was made on. Created without a user_version
// change, so an older build never reads it; its trigger drops a surface with the reply that made it.
const JOURNAL_CARD_STATE_SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_card_state (
  session_id TEXT NOT NULL,
  surface_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  base INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(session_id, surface_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS journal_card_state_item ON journal_card_state(session_id, item_id);
CREATE TRIGGER IF NOT EXISTS journal_card_state_removed AFTER DELETE ON journal_items
BEGIN
  DELETE FROM journal_card_state WHERE session_id=OLD.session_id AND item_id=OLD.item_id;
END;`

/** Bounds one chat's saved card state: per surface, and how many surfaces it keeps. */
export const JOURNAL_CARD_STATE_MAX_JSON_BYTES = 64 * 1024
export const JOURNAL_CARD_STATE_MAX_SURFACES = 200

export type JournalCardStateRow = {
  surfaceId: string
  itemId: string
  base: number
  dataModel: Record<string, unknown>
}

export type JournalCardStateWrite = JournalCardStateRow & { sessionId: string; now: number }

export function ensureJournalCardStateTable(db: Database.Database): void {
  db.exec(JOURNAL_CARD_STATE_SCHEMA)
}

export function readJournalCardStates(
  db: Database.Database,
  sessionId: string
): JournalCardStateRow[] {
  return db
    .prepare(
      `SELECT surface_id,item_id,base,data_json FROM journal_card_state WHERE session_id=?
        ORDER BY updated_at DESC LIMIT ?`
    )
    .all(sessionId, JOURNAL_CARD_STATE_MAX_SURFACES)
    .flatMap((row) => {
      try {
        const dataModel = JSON.parse(String(row.data_json)) as unknown
        return typeof dataModel === 'object' && dataModel !== null && !Array.isArray(dataModel)
          ? [
              {
                surfaceId: String(row.surface_id),
                itemId: String(row.item_id),
                base: Number(row.base),
                dataModel: dataModel as Record<string, unknown>
              }
            ]
          : []
      } catch {
        return []
      }
    })
}

/** Saves one surface's edits; the chat keeps its most recent surfaces up to the cap. */
export function writeJournalCardState(db: Database.Database, write: JournalCardStateWrite): void {
  db.prepare(
    `INSERT INTO journal_card_state(session_id,surface_id,item_id,base,data_json,updated_at)
      VALUES(?,?,?,?,?,?)
      ON CONFLICT(session_id,surface_id) DO UPDATE SET item_id=excluded.item_id,
        base=excluded.base,data_json=excluded.data_json,updated_at=excluded.updated_at`
  ).run(
    write.sessionId,
    write.surfaceId,
    write.itemId,
    write.base,
    JSON.stringify(write.dataModel),
    write.now
  )
  db.prepare(
    `DELETE FROM journal_card_state WHERE session_id=? AND surface_id NOT IN (
      SELECT surface_id FROM journal_card_state WHERE session_id=? ORDER BY updated_at DESC LIMIT ?)`
  ).run(write.sessionId, write.sessionId, JOURNAL_CARD_STATE_MAX_SURFACES)
}

// Writes share one lane of their own on the writer worker; reads use the reader pool.
const LANE = 'journal.card-state'

/** A chat's card edits, outside any chat's lane: never SQL on Electron main. */
export class JournalSqlCardStates {
  constructor(
    private readonly db: Pick<JournalSqlDatabase, 'readers' | 'serialize' | 'readOnly'>
  ) {}

  async read(sessionId: string): Promise<JournalCardStateRow[]> {
    const result = await this.db.readers.database({ kind: 'card-states', sessionId })
    if (result.kind !== 'card-states') {
      throw new Error('journal reader returned no card states')
    }
    return result.rows
  }

  async write(write: Omit<JournalCardStateWrite, 'now'>): Promise<boolean> {
    if (this.db.readOnly) {
      return false
    }
    await this.db.serialize(LANE, (writer) =>
      writer.maintain({ kind: 'card-state-write', write: { ...write, now: Date.now() } })
    )
    return true
  }
}
