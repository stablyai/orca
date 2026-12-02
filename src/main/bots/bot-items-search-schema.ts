// The item search index: one FTS5 table over each item's fields and each event's prose, kept by triggers so
// a write and its index rows share one transaction. trigram tokens, because only they match a CJK substring.
import type SyncDatabase from '../sqlite/sync-database'

/** The index's shape and body rules. Bumped, the next open rebuilds it instead of reading a stale one. */
export const ITEM_SEARCH_RULES = 1

/** An item row's searchable text: what the owner wrote about the item itself. */
const itemBody = (row: string): string =>
  `trim(coalesce(${row}.title, '') || ' ' || coalesce(${row}.description, '') || ' ' || coalesce(${row}.done_means, ''))`

/** An event row's searchable text: the prose a person wrote on it, and nothing of the plumbing. */
const eventBody = (row: string): string => `CASE ${row}.kind
      WHEN 'commented' THEN json_extract(${row}.data, '$.text')
      WHEN 'status' THEN json_extract(${row}.data, '$.note')
      WHEN 'edited' THEN json_extract(${row}.data, '$.note')
    END`

/** An item's index row is `2 * number`, an event's is `2 * id + 1`: stable, never colliding, so a change
 *  deletes exactly the row it replaces instead of scanning the index. */
const ITEM_ROWID = 'number * 2'
const EVENT_ROWID = 'id * 2 + 1'

const ITEM_SEARCH_DDL = `
CREATE VIRTUAL TABLE IF NOT EXISTS item_search USING fts5(
  body,
  item_uid UNINDEXED,
  event_id UNINDEXED,
  tokenize = 'trigram'
);
CREATE TABLE IF NOT EXISTS item_search_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS trg_item_search_item_insert AFTER INSERT ON items
BEGIN
  INSERT INTO item_search(rowid, body, item_uid, event_id)
  VALUES (NEW.${ITEM_ROWID}, ${itemBody('NEW')}, NEW.uid, NULL);
END;

CREATE TRIGGER IF NOT EXISTS trg_item_search_item_update
AFTER UPDATE OF number, title, description, done_means ON items
BEGIN
  DELETE FROM item_search WHERE rowid IN (OLD.${ITEM_ROWID}, NEW.${ITEM_ROWID});
  INSERT INTO item_search(rowid, body, item_uid, event_id)
  VALUES (NEW.${ITEM_ROWID}, ${itemBody('NEW')}, NEW.uid, NULL);
END;

CREATE TRIGGER IF NOT EXISTS trg_item_search_item_delete AFTER DELETE ON items
BEGIN
  DELETE FROM item_search WHERE rowid = OLD.${ITEM_ROWID};
END;

CREATE TRIGGER IF NOT EXISTS trg_item_search_event_insert AFTER INSERT ON item_events
BEGIN
  DELETE FROM item_search WHERE rowid = NEW.${EVENT_ROWID};
  INSERT INTO item_search(rowid, body, item_uid, event_id)
  SELECT NEW.${EVENT_ROWID}, ${eventBody('NEW')}, NEW.item_uid, NEW.id
   WHERE coalesce(${eventBody('NEW')}, '') <> '';
END;

CREATE TRIGGER IF NOT EXISTS trg_item_search_event_update
AFTER UPDATE OF id, item_uid, data ON item_events
BEGIN
  DELETE FROM item_search WHERE rowid IN (OLD.${EVENT_ROWID}, NEW.${EVENT_ROWID});
  INSERT INTO item_search(rowid, body, item_uid, event_id)
  SELECT NEW.${EVENT_ROWID}, ${eventBody('NEW')}, NEW.item_uid, NEW.id
   WHERE coalesce(${eventBody('NEW')}, '') <> '';
END;

CREATE TRIGGER IF NOT EXISTS trg_item_search_event_delete AFTER DELETE ON item_events
BEGIN
  DELETE FROM item_search WHERE rowid = OLD.${EVENT_ROWID};
END;
`

const ITEM_SEARCH_BACKFILL = `
INSERT INTO item_search(rowid, body, item_uid, event_id)
SELECT ${ITEM_ROWID}, ${itemBody('items')}, uid, NULL FROM items;
INSERT INTO item_search(rowid, body, item_uid, event_id)
SELECT ${EVENT_ROWID}, ${eventBody('item_events')}, item_uid, id FROM item_events
 WHERE coalesce(${eventBody('item_events')}, '') <> '';
INSERT OR REPLACE INTO item_search_meta(key, value) VALUES ('rules', '${ITEM_SEARCH_RULES}');
`

/** Everything the index needs on disk: the table is only usable when all of it is there. */
const ITEM_SEARCH_OBJECTS = [
  'item_search',
  'item_search_meta',
  'trg_item_search_item_insert',
  'trg_item_search_item_update',
  'trg_item_search_item_delete',
  'trg_item_search_event_insert',
  'trg_item_search_event_update',
  'trg_item_search_event_delete'
] as const

/** The index as this build reads it: every object there and the body rules current. A migration that
 *  copies `items` or `item_events` drops the triggers with them, and this says so. */
export function itemSearchIntact(db: SyncDatabase): boolean {
  try {
    const named = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE name IN (${ITEM_SEARCH_OBJECTS.map(() => '?').join(', ')})`
      )
      .all(...ITEM_SEARCH_OBJECTS)
    if (named.length < ITEM_SEARCH_OBJECTS.length) {
      return false
    }
    const rules = db.prepare("SELECT value FROM item_search_meta WHERE key = 'rules'").get()
    return rules?.value === String(ITEM_SEARCH_RULES)
  } catch {
    return false
  }
}

/** Makes the index when the file has none, or rebuilds a partial one; false when the disk refuses, so a
 *  search answers "unavailable" rather than a false zero. */
export function ensureItemSearchIndex(db: SyncDatabase): boolean {
  if (itemSearchIntact(db)) {
    return true
  }
  try {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec('DROP TABLE IF EXISTS item_search; DROP TABLE IF EXISTS item_search_meta;')
      db.exec(ITEM_SEARCH_DDL)
      db.exec(ITEM_SEARCH_BACKFILL)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    return true
  } catch (error) {
    console.warn('[bots] items: no search index this run; search reports itself unavailable', error)
    return false
  }
}
