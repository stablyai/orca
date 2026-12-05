import type Database from '../../../sqlite/sync-database'

// A chat's card edits (design: native ```orca-ui cards): one row per surface, the values the person
// wrote by pointer, the agent message count they were made on (`base`) and the reply holding the
// last of those messages (`at_item_id`). Created without a user_version change, so an older build
// never reads it. A row goes when the reply that made the surface or the one its base ends in leaves
// the chat's current epoch (rewind, delete); retiring an old epoch keeps rows a newer epoch copied.
const JOURNAL_CARD_STATE_SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_card_state (
  session_id TEXT NOT NULL,
  surface_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  at_item_id TEXT NOT NULL,
  base INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(session_id, surface_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS journal_card_state_item ON journal_card_state(session_id, item_id);
CREATE INDEX IF NOT EXISTS journal_card_state_at_item ON journal_card_state(session_id, at_item_id);
CREATE TRIGGER IF NOT EXISTS journal_card_state_removed AFTER DELETE ON journal_items
BEGIN
  DELETE FROM journal_card_state WHERE session_id=OLD.session_id
    AND (item_id=OLD.item_id OR at_item_id=OLD.item_id)
    AND NOT EXISTS (SELECT 1 FROM journal_items WHERE session_id=OLD.session_id AND item_id=OLD.item_id
      AND epoch=(SELECT epoch FROM journal_chat_state WHERE session_id=OLD.session_id));
END;`

/** Bounds one surface's saved edits after merging, so a read of a page stays small. Counted in
 *  UTF-16 units, as the request schema counts them. */
const MAX_JSON_LENGTH = 16 * 1024
const MAX_PATCHES = 64

/** A reply of the chat's current epoch, one primary-key lookup. */
const LIVE_ITEM = (column: string): string =>
  `EXISTS (SELECT 1 FROM journal_items WHERE session_id=? AND item_id=${column}
    AND epoch=(SELECT epoch FROM journal_chat_state WHERE session_id=?))`

export type JournalCardStateRow = {
  surfaceId: string
  itemId: string
  /** The reply holding the last agent message counted in `base`. */
  atItemId: string
  base: number
  /** Values by JSON Pointer. */
  patches: Record<string, unknown>
}

export type JournalCardStateWrite = JournalCardStateRow & { sessionId: string; now: number }

/** Why a write stored nothing: the card moved on past it, the merged edits are over the cap, or its reply left the chat. */
export type JournalCardStateRefusal = 'stale' | 'too-large' | 'gone'

export function ensureJournalCardStateTable(db: Database.Database): void {
  db.exec(JOURNAL_CARD_STATE_SCHEMA)
}

/** Rows whose replies are still in the chat; a row a rewind left behind before its epoch retired isn't. */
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
      `SELECT surface_id,item_id,at_item_id,base,data_json FROM journal_card_state
        WHERE session_id=? AND surface_id IN (${surfaceIds.map(() => '?').join(',')})
          AND ${LIVE_ITEM('journal_card_state.item_id')} AND ${LIVE_ITEM('journal_card_state.at_item_id')}`
    )
    .all(sessionId, ...surfaceIds, sessionId, sessionId, sessionId, sessionId)
    .flatMap((row) => {
      const patches = parseObject(String(row.data_json))
      return patches
        ? [
            {
              surfaceId: String(row.surface_id),
              itemId: String(row.item_id),
              atItemId: String(row.at_item_id),
              base: Number(row.base),
              patches
            }
          ]
        : []
    })
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseObject(json: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(json)
    return isPlainRecord(value) ? value : null
  } catch {
    return null
  }
}

/**
 * Saves one surface's edits, merged into what another device saved on the same agent messages, so two
 * devices editing different fields both keep theirs. Null when saved; otherwise why nothing was
 * stored. An edit made on older agent messages than the stored one is stale; a stored row whose base
 * a rewind removed counts as absent, so the card's rebuilt revision can save again.
 */
export function writeJournalCardState(
  db: Database.Database,
  write: JournalCardStateWrite
): JournalCardStateRefusal | null {
  const live = (itemId: string): boolean =>
    db.prepare(`SELECT ${LIVE_ITEM('?')} AS live`).get(write.sessionId, itemId, write.sessionId)
      ?.live === 1
  if (!live(write.itemId) || (write.atItemId !== write.itemId && !live(write.atItemId))) {
    return 'gone'
  }
  const stored = db
    .prepare(
      'SELECT base,at_item_id,data_json FROM journal_card_state WHERE session_id=? AND surface_id=?'
    )
    .get(write.sessionId, write.surfaceId)
  const storedAt = stored ? String(stored.at_item_id) : null
  const kept =
    storedAt !== null && (storedAt === write.atItemId || live(storedAt)) ? stored : undefined
  const storedBase = kept ? Number(kept.base) : 0
  if (storedBase > write.base) {
    return 'stale'
  }
  const previous =
    kept && storedBase === write.base && storedAt === write.atItemId
      ? parseObject(String(kept.data_json))
      : null
  // Spread defines own keys, so a "__proto__" pointer can't replace the prototype.
  const patches = { ...previous, ...write.patches }
  const json = JSON.stringify(patches)
  if (Object.keys(patches).length > MAX_PATCHES || json.length > MAX_JSON_LENGTH) {
    return 'too-large'
  }
  db.prepare(
    `INSERT INTO journal_card_state(session_id,surface_id,item_id,at_item_id,base,data_json,updated_at)
      VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(session_id,surface_id) DO UPDATE SET item_id=excluded.item_id,
        at_item_id=excluded.at_item_id,base=excluded.base,data_json=excluded.data_json,
        updated_at=excluded.updated_at`
  ).run(write.sessionId, write.surfaceId, write.itemId, write.atItemId, write.base, json, write.now)
  return null
}
