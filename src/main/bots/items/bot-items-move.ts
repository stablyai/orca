// A moving bot's items as rows: read on the old computer, written in one transaction on the new one. Uids
// stay. Numbers and event ids are counted per computer, so each goes up by one fixed amount here.
import { z } from 'zod'
import { botItemEventId, parseBotItemEventId } from '#shared/bots/items/bot-items'
import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type SyncDatabase from '../../sqlite/sync-database'
import { hasItemSlackIntentsTable, reconcileSlackIntents } from './bot-item-slack-intents'
import { hasKeptWaitingAsks } from './bot-item-waiting-ask-keep'
import { BOT_ITEMS_MIGRATIONS } from './bot-items-schema'

const OF_ITEMS = 'item_uid IN (SELECT uid FROM items WHERE owner_bot_id = ?)'
/** The bot's rows by table, in the order they are written: a trigger on links reads items and events.
 *  `events`: the columns that hold an event's id, and `json` the ones that may hold ids in their JSON. Every other table is made from these. */
const TABLES = {
  items: {
    of: 'owner_bot_id = ?',
    json: ['source', 'made_by'],
    events: [
      'question_event',
      'wait_event',
      'reassign_event',
      'last_event_id',
      'others_last_event_id'
    ]
  },
  item_events: { of: OF_ITEMS, json: ['actor', 'data'], events: ['id', 'action'] },
  item_links: { of: OF_ITEMS, json: [], events: ['added_event'] },
  bot_pr_watches: { of: 'bot_id = ?', json: ['data'], events: [] },
  item_slack_intents: { of: OF_ITEMS, json: ['card'], events: ['cycle', 'desired_event'] }
} satisfies Record<string, { of: string; json: string[]; events: string[] }>
type Table = keyof typeof TABLES
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the keys of a literal
const NAMES = Object.keys(TABLES) as Table[]
/** Numbers in the JSON that name an event; `ask` is a card's question. */
const JSON_EVENTS = ['ownerEventId', 'scannedEventId', 'ask']

type Row = Record<string, string | number | null>
export type MovedItems = { version: number; rows: Record<Table, Row[]> }
export const MovedItems = lazyZodSchema((): z.ZodType<MovedItems> => {
  const rows = z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()])))
  return z.strictObject({
    version: z.number(),
    rows: z.strictObject({
      items: rows,
      item_events: rows,
      item_links: rows,
      bot_pr_watches: rows,
      item_slack_intents: rows
    })
  })
})

/** What was added here to the bot's item numbers and event ids, and the newest number since. */
export type MovedItemsBy = { numbers: number; events: number; newest: number }

/** `home`: a link to a file in it is kept as one from the home, wherever that is. */
export function readMovingItems(db: SyncDatabase, botId: string, home: string): MovedItems {
  const read = (table: Table) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tables hold no blobs, and numbers are read as such
    db.prepare(`SELECT * FROM ${table} WHERE ${TABLES[table].of}`).all(botId) as Row[]
  const inHome = (row: Row): Row => {
    const ref = row.kind === 'file' ? relativePathInsideRoot(home, String(row.ref)) : null
    return ref ? { ...row, ref } : row
  }
  return {
    version: Number(db.pragma('user_version', { simple: true })),
    rows: {
      items: read('items'),
      item_events: read('item_events'),
      item_links: read('item_links').map(inHome),
      bot_pr_watches: read('bot_pr_watches'),
      item_slack_intents: read('item_slack_intents')
    }
  }
}

/** False when a newer Orca wrote them. */
export function takesMovedItems(db: SyncDatabase, { version, rows }: MovedItems): boolean {
  return (
    version <= BOT_ITEMS_MIGRATIONS.length &&
    NAMES.every((table) => {
      const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all(table)
      const known = new Set(columns.map(({ name }) => name))
      return rows[table].every((row) => Object.keys(row).every((column) => known.has(column)))
    })
  )
}

/** In the caller's transaction, once for each move. `ids`: what the bot's chats, and the computer itself, are
 *  called here instead. */
export function writeMovedItems(
  db: SyncDatabase,
  moveId: string,
  { rows }: MovedItems,
  ids: Readonly<Record<string, string>>
): MovedItemsBy {
  db.exec(`CREATE TABLE IF NOT EXISTS item_moves (
    move_id TEXT PRIMARY KEY, numbers INTEGER NOT NULL, events INTEGER NOT NULL
  ) WITHOUT ROWID`)
  const newest = () => Number(db.prepare('SELECT MAX(number) AS n FROM items').get()?.n ?? 0)
  const done = db.prepare('SELECT numbers, events FROM item_moves WHERE move_id = ?').get(moveId)
  if (done) {
    return { numbers: Number(done.numbers), events: Number(done.events), newest: newest() }
  }
  const hasIntents = hasItemSlackIntentsTable(db)
  if (hasIntents) {
    // Before the events below, which plan no card here: what they asked was asked there.
    reconcileSlackIntents(db)
  }
  // The bot was here before and comes back: these are its newer ones.
  const uids = JSON.stringify(rows.items.map(({ uid }) => uid))
  const derived = hasKeptWaitingAsks(db) ? ['item_waiting_asks'] : []
  for (const table of [...NAMES.filter((name) => name !== 'items'), ...derived]) {
    db.prepare(`DELETE FROM ${table} WHERE item_uid IN (SELECT value FROM json_each(?))`).run(uids)
  }
  db.prepare('DELETE FROM items WHERE uid IN (SELECT value FROM json_each(?))').run(uids)

  const numbers = newest()
  const last = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'item_events'").get()
  const events = Number(last?.seq ?? 0)
  // 0 and null name no event.
  const eventHere = (id: number) => (id > 0 ? id + events : id)
  const inJson = (value: unknown, key = ''): unknown => {
    if (typeof value === 'string') {
      const event = key === 'answers' ? parseBotItemEventId(value) : null
      return event === null ? textHere(value) : botItemEventId(eventHere(event))
    }
    if (typeof value === 'number') {
      return JSON_EVENTS.includes(key) ? eventHere(value) : value
    }
    if (Array.isArray(value)) {
      return value.map((each) => inJson(each, key))
    }
    return value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).map(([name, each]) => [name, inJson(each, name)]))
      : value
  }
  const textHere = (text: string) => (Object.hasOwn(ids, text) ? ids[text] : text)
  const valueHere = (table: Table, column: string, value: Row[string]) => {
    if (typeof value === 'number') {
      const isEvent = (TABLES[table].events as string[]).includes(column)
      return isEvent ? eventHere(value) : column === 'number' ? value + numbers : value
    }
    return value !== null && (TABLES[table].json as string[]).includes(column)
      ? JSON.stringify(inJson(JSON.parse(value)))
      : value && textHere(value)
  }
  for (const table of NAMES) {
    for (const row of rows[table]) {
      const columns = Object.keys(row)
      db.prepare(
        `INSERT OR REPLACE INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
      ).run(...columns.map((column) => valueHere(table, column, row[column]!)))
    }
  }
  if (hasIntents) {
    // An open card is drawn again, as its buttons name the question as the old computer did.
    db.prepare(
      `UPDATE item_slack_intents SET acked_revision = 0
       WHERE state = 'open' AND item_uid IN (SELECT value FROM json_each(?))`
    ).run(uids)
    db.prepare(
      `UPDATE item_slack_intents SET desired_event = (SELECT COALESCE(MAX(id), 0) FROM item_events)
       WHERE item_uid = '' AND cycle = 0`
    ).run()
  }
  db.prepare('INSERT INTO item_moves VALUES (?, ?, ?)').run(moveId, numbers, events)
  return { numbers, events, newest: newest() }
}
