// A moved bot's rows: its items (with their links and events) and its work records, read on the old
// computer and written on the new one in one transaction per store. The bot's own id and its chats'
// ids are rewritten to the new ones; item numbers and event ids are given fresh, since the new
// computer's other bots already hold theirs. Anything naming another bot stays as it was.
import type SyncDatabase from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'

export type BotMoveRow = Record<string, unknown>

export type BotMoveItemRows = { items: BotMoveRow[]; links: BotMoveRow[]; events: BotMoveRow[] }

/** Old id → new id: the bot's own, and each chat that was re-attached on the new computer. */
export type BotMoveRekey = {
  ids: Readonly<Record<string, string>>
  /** Where an item whose chat wasn't carried lands: the new bot's Home chat. */
  fallbackChatId: string
  /** The ids the rows get here, old → new, for every item and work row, chosen and recorded before
   *  the import so an import whose answer was lost can be taken back exactly. */
  newIds: Readonly<Record<string, string>>
  /** The old bot's id: every row must be its own, or its own items', or the import is refused. */
  ownerBotId: string
}

/** The package is checked whole, but its rows are still the old computer's word: a row that isn't
 *  the moving bot's own, or that hangs off another item, never lands under someone else here. */
function assertOwnRows(
  rows: BotMoveItemRows,
  work: readonly BotMoveRow[],
  rekey: Pick<BotMoveRekey, 'ids' | 'newIds' | 'ownerBotId'>
): void {
  const owner = rekey.ownerBotId
  // A row without a recorded new id would land where undo can't take it back, and one without the
  // new bot's id would land under the old bot's.
  if (
    !Object.hasOwn(rekey.ids, owner) ||
    [...rows.items.map((item) => item.uid), ...work.map((row) => row.id)].some(
      (id) => !Object.hasOwn(rekey.newIds, String(id))
    )
  ) {
    throw new Error('bot-move-rows-ids')
  }
  const uids = new Set(rows.items.map((item) => String(item.uid)))
  if (
    rows.items.some((item) => item.owner_bot_id !== owner) ||
    [...rows.links, ...rows.events].some((row) => !uids.has(String(row.item_uid))) ||
    work.some((row) => row.bot_id !== owner)
  ) {
    throw new Error('bot-move-rows-scope')
  }
}

function plain(row: SqliteRow): BotMoveRow {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      typeof value === 'bigint' ? Number(value) : value
    ])
  )
}

/** Exact string values only, at any depth: free text that mentions an id is history, left alone. */
export function rekeyJson(value: unknown, ids: Readonly<Record<string, string>>): unknown {
  if (typeof value === 'string') {
    return Object.hasOwn(ids, value) ? ids[value] : value
  }
  if (Array.isArray(value)) {
    return value.map((entry) => rekeyJson(entry, ids))
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, rekeyJson(entry, ids)])
    )
  }
  return value
}

function rekeyJsonText(text: unknown, ids: Readonly<Record<string, string>>): unknown {
  if (typeof text !== 'string') {
    return text
  }
  try {
    return JSON.stringify(rekeyJson(JSON.parse(text), ids))
  } catch {
    return text
  }
}

export function exportBotItemRows(db: SyncDatabase, botId: string): BotMoveItemRows {
  const items = db.prepare('SELECT * FROM items WHERE owner_bot_id = ? ORDER BY number').all(botId)
  const inItems = 'item_uid IN (SELECT uid FROM items WHERE owner_bot_id = ?)'
  return {
    items: items.map(plain),
    links: db.prepare(`SELECT * FROM item_links WHERE ${inItems}`).all(botId).map(plain),
    events: db
      .prepare(`SELECT * FROM item_events WHERE ${inItems} ORDER BY id`)
      .all(botId)
      .map(plain)
  }
}

function tableColumns(db: SyncDatabase, table: string): Set<string> {
  return new Set(
    db
      .prepare(`SELECT name FROM pragma_table_info('${table}')`)
      .all()
      .map((row) => String(row.name))
  )
}

/** A value as SQLite takes it: rows came in as JSON, so anything else is stored as its JSON text. */
function sqlValue(value: unknown): string | number | null {
  if (typeof value === 'string' || typeof value === 'number') {
    return value
  }
  if (typeof value === 'bigint') {
    return Number(value)
  }
  return value === null || value === undefined ? null : JSON.stringify(value)
}

function insert(db: SyncDatabase, table: string, row: BotMoveRow, columns: Set<string>): number {
  // A column the row doesn't carry takes the table's default.
  const keys = Object.keys(row).filter((key) => row[key] !== undefined)
  if (keys.some((key) => !columns.has(key))) {
    throw new Error('bot-move-rows-schema')
  }
  try {
    const result = db
      .prepare(
        `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`
      )
      .run(...keys.map((key) => sqlValue(row[key])))
    return Number(result.lastInsertRowid)
  } catch (error) {
    // SQLITE_CONSTRAINT_UNIQUE or _PRIMARYKEY: the rows are already here (an import repeated
    // without its drop). Any other constraint keeps its own error.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads one optional field; anything else counts as 0.
    if ([2067, 1555].includes((error as { errcode?: number } | null)?.errcode ?? 0)) {
      throw new Error('bot-move-rows-conflict')
    }
    throw error
  }
}

function inTransaction<T>(db: SyncDatabase, work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/** Writes the items under the new bot, numbered after this computer's last item. Returns the old
 *  number of each item with its new one, for the new bot's first turn. */
export function importBotItemRows(
  db: SyncDatabase,
  rows: BotMoveItemRows,
  rekey: BotMoveRekey
): Record<number, number> {
  assertOwnRows(rows, [], rekey)
  return inTransaction(db, () => {
    // Fresh uids: the computer may still hold this bot's items from before (a move back), and a uid
    // is unique across all owners. Text naming an old uid in actor or data follows it.
    const uids = rekey.newIds
    const ids = { ...rekey.ids, ...uids }
    const uidOf = (value: unknown): string => uids[String(value)] ?? String(value)
    const columns = {
      items: tableColumns(db, 'items'),
      links: tableColumns(db, 'item_links'),
      events: tableColumns(db, 'item_events')
    }
    const eventIds = new Map<number, number>()
    for (const event of rows.events) {
      const { id, ...rest } = event
      const newId = insert(
        db,
        'item_events',
        {
          ...rest,
          item_uid: uidOf(rest.item_uid),
          actor: rekeyJsonText(rest.actor, ids),
          data: rekeyJsonText(rest.data, ids),
          // Mail it owed on the old computer was for chats that aren't here.
          mail: null,
          action: 0
        },
        columns.events
      )
      eventIds.set(Number(id), newId)
    }
    // An action names the first event of its write; mapped once every event has its new id.
    const setAction = db.prepare('UPDATE item_events SET action = ? WHERE id = ?')
    for (const event of rows.events) {
      const newId = eventIds.get(Number(event.id))!
      setAction.run(eventIds.get(Number(event.action)) ?? newId, newId)
    }
    const mapEvent = (value: unknown): unknown =>
      typeof value === 'number' && value > 0 ? (eventIds.get(value) ?? 0) : value
    const last = db.prepare('SELECT COALESCE(MAX(number), 0) AS last FROM items').get()
    let next = Number(last?.last ?? 0)
    const numbers: Record<number, number> = {}
    for (const item of rows.items) {
      next += 1
      numbers[Number(item.number)] = next
      const chat = String(item.chat_id)
      insert(
        db,
        'items',
        {
          ...item,
          uid: uidOf(item.uid),
          number: next,
          owner_bot_id: ids[String(item.owner_bot_id)] ?? item.owner_bot_id,
          chat_id: ids[chat] ?? rekey.fallbackChatId,
          made_by: rekeyJsonText(item.made_by, ids),
          question_event: mapEvent(item.question_event),
          wait_event: mapEvent(item.wait_event),
          reassign_event: mapEvent(item.reassign_event),
          last_event_id: mapEvent(item.last_event_id),
          others_last_event_id: mapEvent(item.others_last_event_id)
        },
        columns.items
      )
    }
    for (const link of rows.links) {
      insert(
        db,
        'item_links',
        { ...link, item_uid: uidOf(link.item_uid), added_event: mapEvent(link.added_event) },
        columns.links
      )
    }
    return numbers
  })
}

export function exportBotWorkRows(db: SyncDatabase, botId: string): BotMoveRow[] {
  return db
    .prepare('SELECT * FROM bot_work WHERE bot_id = ? ORDER BY created_at')
    .all(botId)
    .map(plain)
}

/** Work records as history: the dispatches and threads they name stay on the old computer. */
export function importBotWorkRows(
  db: SyncDatabase,
  rows: readonly BotMoveRow[],
  rekey: BotMoveRekey
): void {
  assertOwnRows({ items: [], links: [], events: [] }, rows, rekey)
  inTransaction(db, () => {
    const columns = tableColumns(db, 'bot_work')
    for (const row of rows) {
      insert(
        db,
        'bot_work',
        {
          ...row,
          // A fresh id, as items get: the computer may still hold this bot's rows from before.
          id: rekey.newIds[String(row.id)],
          bot_id: rekey.ids[String(row.bot_id)] ?? row.bot_id,
          current: 0,
          closed_at: row.closed_at ?? row.created_at,
          close_reason: row.close_reason ?? 'bot_gone'
        },
        columns
      )
    }
  })
}

/** Takes back a move's imported items (with their links and events) by their new uids. */
export function dropBotItemRows(db: SyncDatabase, uids: readonly string[]): void {
  inTransaction(db, () => {
    for (const uid of uids) {
      db.prepare('DELETE FROM item_links WHERE item_uid = ?').run(uid)
      db.prepare('DELETE FROM item_events WHERE item_uid = ?').run(uid)
      db.prepare('DELETE FROM items WHERE uid = ?').run(uid)
    }
  })
}

/** Takes back a move's imported work rows by their new ids. */
export function dropBotWorkRows(db: SyncDatabase, ids: readonly string[]): void {
  inTransaction(db, () => {
    for (const id of ids) {
      db.prepare('DELETE FROM bot_work WHERE id = ?').run(id)
    }
  })
}
