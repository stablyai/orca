import type Database from '../../../sqlite/sync-database'
import type { JournalSqlDatabase } from '../database/journal-sql-database'
import {
  orcaUiGetAt,
  orcaUiPointerSegments,
  orcaUiSetAt,
  type OrcaUiJson,
  type OrcaUiObject
} from '../../../../shared/native-chat/cards/orca-ui-data-model'

// A chat's card edits (design: native ```orca-ui cards): one row per surface, the data model the
// person left it at and the agent message count it was made on. Created without a user_version
// change, so an older build never reads it; its trigger drops a surface with the reply that made it,
// and a write lands only while that reply exists, so no row outlives its chat.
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

/** Bounds one surface's saved state (the params refuse more), so a read of a page stays small. */
export const JOURNAL_CARD_STATE_MAX_JSON_BYTES = 16 * 1024

export type JournalCardStateRow = {
  surfaceId: string
  itemId: string
  base: number
  dataModel: Record<string, unknown>
}

/** `changed`: the pointers this edit wrote. When the stored state was made on the same agent
 *  messages, only those are taken from `dataModel`, so two devices editing different fields of one
 *  card both keep their edits. */
export type JournalCardStateWrite = JournalCardStateRow & {
  sessionId: string
  changed: readonly string[]
  now: number
}

export function ensureJournalCardStateTable(db: Database.Database): void {
  db.exec(JOURNAL_CARD_STATE_SCHEMA)
}

export function readJournalCardStates(
  db: Database.Database,
  sessionId: string,
  surfaceIds: readonly string[]
): JournalCardStateRow[] {
  if (surfaceIds.length === 0) {
    return []
  }
  return db
    .prepare(
      `SELECT surface_id,item_id,base,data_json FROM journal_card_state
        WHERE session_id=? AND surface_id IN (${surfaceIds.map(() => '?').join(',')})`
    )
    .all(sessionId, ...surfaceIds)
    .flatMap((row) => {
      const dataModel = parseObject(String(row.data_json))
      return dataModel
        ? [
            {
              surfaceId: String(row.surface_id),
              itemId: String(row.item_id),
              base: Number(row.base),
              dataModel
            }
          ]
        : []
    })
}

function parseObject(json: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(json) as unknown
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/** Saves one surface's edits, merged into what another device saved on the same agent messages.
 *  Only while the reply that made the surface is still in the chat: a late write never outlives it. */
export function writeJournalCardState(db: Database.Database, write: JournalCardStateWrite): void {
  const stored = db
    .prepare('SELECT base,data_json FROM journal_card_state WHERE session_id=? AND surface_id=?')
    .get(write.sessionId, write.surfaceId)
  let dataModel: OrcaUiJson | undefined = write.dataModel as OrcaUiObject
  const previous =
    stored && Number(stored.base) === write.base ? parseObject(String(stored.data_json)) : null
  if (previous) {
    dataModel = previous as OrcaUiObject
    for (const pointer of write.changed) {
      const segments = orcaUiPointerSegments(pointer)
      if (segments) {
        dataModel = orcaUiSetAt(
          dataModel,
          segments,
          orcaUiGetAt(write.dataModel as OrcaUiObject, segments) as OrcaUiJson | undefined
        )
      }
    }
  }
  db.prepare(
    `INSERT INTO journal_card_state(session_id,surface_id,item_id,base,data_json,updated_at)
      SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM journal_items WHERE session_id=? AND item_id=?)
      ON CONFLICT(session_id,surface_id) DO UPDATE SET item_id=excluded.item_id,
        base=excluded.base,data_json=excluded.data_json,updated_at=excluded.updated_at`
  ).run(
    write.sessionId,
    write.surfaceId,
    write.itemId,
    write.base,
    JSON.stringify(dataModel ?? {}),
    write.now,
    write.sessionId,
    write.itemId
  )
}

// Writes share one lane of their own on the writer worker; reads use the reader pool.
const LANE = 'journal.card-state'

/** A chat's card edits, outside any chat's lane: never SQL on Electron main. */
export class JournalSqlCardStates {
  constructor(
    private readonly db: Pick<JournalSqlDatabase, 'readers' | 'serialize' | 'readOnly'>
  ) {}

  async read(sessionId: string, surfaceIds: readonly string[]): Promise<JournalCardStateRow[]> {
    const result = await this.db.readers.database({ kind: 'card-states', sessionId, surfaceIds })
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
