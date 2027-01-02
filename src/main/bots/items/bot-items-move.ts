// A moving bot's items as rows: read on the old computer, written in one transaction on the new one. Uids
// stay. Numbers and event ids are counted per computer: an item has the number it had here before, else
// keeps its own where that is above all here, else gets the next. Every event id goes up by one fixed
// amount. A link to an item gets that item's number here, and is dropped where that item stayed. What people
// and agents wrote stays as it is: item_old_numbers says what its numbers named (BotItemsTables.byNumber).
import { BOT_ITEM_LIMITS, botItemEventId, parseBotItemEventId } from '#shared/bots/items/bot-items'
import { BOT_ITEM_ASK_LIMITS } from '#shared/bots/items/bot-item-ask'
import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import type SyncDatabase from '../../sqlite/sync-database'
import { reconcileSlackIntents } from './bot-item-slack-intents'
import { hasKeptWaitingAsks } from './bot-item-waiting-ask-keep'
import { BOT_ITEMS_MIGRATIONS } from './bot-items-schema'
import {
  movedUploadIds,
  moveText,
  type MoveStore
} from '../../native-chat/agent-session-journal/forks/chat-move-paths'
import { MovedItemIds, type MovedItemRow as Row, type MovedItems } from './bot-moved-items'

type Table = keyof MovedItems['rows']
const OF_ITEMS = 'item_uid IN (SELECT uid FROM items WHERE owner_bot_id = ?)'
/** The bot's rows by table, in the order they are written: a trigger on links reads items and events.
 *  `events`: the columns that hold an event's id; `json`: those with ids in their JSON. Every other table is
 *  made from these. */
const TABLES: Record<Table, { of: string; json: string[]; events: string[] }> = {
  items: {
    of: 'owner_bot_id = ?',
    json: ['made_by'],
    events: 'question_event wait_event reassign_event last_event_id others_last_event_id'.split(' ')
  },
  item_events: { of: OF_ITEMS, json: ['actor', 'data'], events: ['id', 'action'] },
  item_links: { of: OF_ITEMS, json: [], events: ['added_event'] },
  bot_pr_watches: { of: OF_ITEMS, json: ['data'], events: [] },
  item_slack_intents: { of: OF_ITEMS, json: ['card'], events: ['cycle', 'desired_event'] }
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the keys of a literal
const NAMES = Object.keys(TABLES) as Table[]
/** What names a chat or the computer, as a column and in the JSON; no other text is ever changed for one. */
const IDS = 'chat_id root_chat_id chatId rootChatId hostId sessionId askedInConversation'.split(' ')
/** What a comment says and where its pictures lie, and what a question says: the most that is read of each. */
const SAID: Readonly<Record<string, number>> = {
  text: Infinity,
  path: Infinity,
  context: BOT_ITEM_LIMITS.text,
  prompt: BOT_ITEM_ASK_LIMITS.prompt,
  label: BOT_ITEM_ASK_LIMITS.label,
  detail: BOT_ITEM_ASK_LIMITS.detail
}
/** Numbers in the JSON that name an event; `ask` is a card's question. */
const JSON_EVENTS = ['ownerEventId', 'scannedEventId', 'ask']

const hasTable = (db: SyncDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name))

/** `homes`: the paths of its home. A link to a file in it is kept as one from the home, wherever that is. */
export function readMovingItems(db: SyncDatabase, botId: string, homes: string[]): MovedItems {
  const read = (table: Table) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tables hold no blobs, and numbers are read as such
    db.prepare(`SELECT * FROM ${table} WHERE ${TABLES[table].of}`).all(botId) as Row[]
  const inHome = (row: Row): Row => {
    const paths = homes.map((home) => relativePathInsideRoot(home, String(row.ref)))
    const ref = row.kind === 'file' ? paths.find(Boolean) : null
    return ref ? { ...row, ref } : row
  }
  const numbered = db
    .prepare(
      `SELECT number, uid, owner_bot_id = ? AS own FROM items WHERE owner_bot_id = ? OR uid IN
         (SELECT item_uid FROM item_events
          WHERE kind = 'reassigned' AND json_extract(data, '$.from.botId') = ?)`
    )
    .all(botId, botId, botId)
  return {
    version: Number(db.pragma('user_version', { simple: true })),
    rows: {
      items: read('items'),
      item_events: read('item_events'),
      item_links: read('item_links').map(inHome),
      bot_pr_watches: read('bot_pr_watches'),
      item_slack_intents: read('item_slack_intents')
    },
    oldNumbers: [
      // First what a number means for it now (byNumber), then what it gave away, which stays here.
      ...numbered.filter(({ own }) => own),
      ...(hasTable(db, 'item_old_numbers')
        ? db.prepare('SELECT number, uid FROM item_old_numbers WHERE bot_id = ?').all(botId)
        : []),
      ...numbered
    ].map(({ number, uid }) => ({ number: Number(number), uid: String(uid) }))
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

/** Where the files that comments name lay on the old computer, by upload, and where they lie here. */
export type MovedUploads = {
  from: MoveStore & { names: Record<string, string[]> }
  to: MoveStore
}

/** What an earlier write of this move called them here. */
export function movedItemIds(db: SyncDatabase, moveId: string): MovedItemIds | null {
  const row = hasTable(db, 'item_moves')
    ? db.prepare('SELECT ids FROM item_moves WHERE move_id = ?').get(moveId)
    : undefined
  return row ? MovedItemIds.parse(JSON.parse(String(row.ids))) : null
}

/** In the caller's transaction, once for each move. `ids`: what the bot's chats, and the computer itself, are
 *  called here instead. Returns the newest item number since. */
export function writeMovedItems(
  db: SyncDatabase,
  { moveId, botId }: { moveId: string; botId: string },
  { rows, oldNumbers }: MovedItems,
  ids: Readonly<Record<string, string>>,
  uploads?: MovedUploads
): number {
  const newest = () => Number(db.prepare('SELECT MAX(number) AS n FROM items').get()?.n ?? 0)
  if (movedItemIds(db, moveId)) {
    return newest()
  }
  // Before the events below, which plan no card here: what they asked was asked there.
  reconcileSlackIntents(db)
  // What the bot left here when it went goes: it brings its newer ones.
  const left = db.prepare('SELECT uid FROM items WHERE owner_bot_id = ?').all(botId)
  const uids = JSON.stringify([...rows.items, ...left].map(({ uid }) => uid))
  const among = 'IN (SELECT value FROM json_each(?))'
  // One that was here before has its number from then, which others here know it by.
  const before = db.prepare(`SELECT uid, number FROM items WHERE uid ${among}`).all(uids)
  const known = new Map(before.map(({ uid, number }) => [uid, Number(number)]))
  const top = newest()
  let next = rows.items.reduce((most, { number }) => Math.max(most, Number(number)), top)
  const numbers = Object.fromEntries(
    rows.items
      .toSorted((a, b) => Number(a.number) - Number(b.number))
      .map(({ uid, number }) => [
        String(number),
        known.get(uid!) ?? (Number(number) > top ? Number(number) : ++next)
      ])
  )
  const derived = hasKeptWaitingAsks(db) ? ['item_waiting_asks'] : []
  for (const table of [...NAMES.filter((name) => name !== 'items'), ...derived, 'items']) {
    const uid = table === 'items' ? 'uid' : 'item_uid'
    db.prepare(`DELETE FROM ${table} WHERE ${uid} ${among}`).run(uids)
  }
  db.prepare('DELETE FROM bot_pr_watches WHERE bot_id = ?').run(botId)

  const last = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'item_events'").get()
  const events = Number(last?.seq ?? 0)
  // 0 and null name no event.
  const eventHere = (id: number) => (id > 0 ? id + events : id)
  const names = new Map(Object.entries(uploads?.from.names ?? {}))
  const files = uploads && { ...uploads.from, names, ids: movedUploadIds(moveId, names.keys()) }
  /** An item that stayed has no number here, and its old one is another item's. */
  const itemHere = (ref: string) => (Object.hasOwn(numbers, ref) ? String(numbers[ref]) : null)
  let isTooLong = false
  let keepsWords = false
  const textHere = (key: string, text: string) => {
    if (IDS.includes(key)) {
      return Object.hasOwn(ids, text) ? ids[text]! : text
    }
    if (files && Object.hasOwn(SAID, key) && (key === 'path' || !keepsWords)) {
      const here = moveText(text, files, uploads.to, key === 'path')
      if (here.length <= SAID[key]!) {
        return here
      }
      isTooLong = true
      return text
    }
    const event = key === 'answers' ? parseBotItemEventId(text) : null
    return event === null ? text : botItemEventId(eventHere(event))
  }
  const inJson = (value: unknown, key = ''): unknown => {
    if (typeof value === 'string') {
      return textHere(key, value)
    }
    if (typeof value === 'number') {
      return JSON_EVENTS.includes(key) ? eventHere(value) : value
    }
    if (Array.isArray(value) && key === 'links') {
      return value.flatMap((link) => {
        const ref = /^item:(.+)$/.exec(String(link))?.[1]
        const here = ref === undefined ? null : itemHere(ref)
        return ref === undefined ? [inJson(link, key)] : here === null ? [] : [`item:${here}`]
      })
    }
    if (Array.isArray(value)) {
      return value.map((each) => inJson(each, key))
    }
    return value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).map(([name, each]) => [name, inJson(each, name)]))
      : value
  }
  const valueHere = (table: Table, column: string, value: Row[string]) => {
    if (typeof value === 'number') {
      const isEvent = TABLES[table].events.includes(column)
      return isEvent ? eventHere(value) : column === 'number' ? numbers[value]! : value
    }
    if (value === null) {
      return null
    }
    return TABLES[table].json.includes(column)
      ? JSON.stringify(inJson(JSON.parse(value)))
      : textHere(column, value)
  }
  // With a longer folder name here a question could lose its answers. Then all words of its item keep the old
  // path, as answers are matched to the question by what they quote.
  const inOldWords = new Set<Row[string]>()
  for (const row of rows.item_events) {
    isTooLong = false
    Object.entries(row).forEach(([column, value]) => valueHere('item_events', column, value))
    if (isTooLong) {
      inOldWords.add(row.item_uid!)
    }
  }
  for (const table of NAMES) {
    for (const sentRow of rows[table]) {
      keepsWords = inOldWords.has((table === 'items' ? sentRow.uid : sentRow.item_uid)!)
      const isOfItem = table === 'item_links' && sentRow.kind === 'item'
      const ref = isOfItem ? itemHere(String(sentRow.ref)) : sentRow.ref
      if (isOfItem && ref === null) {
        continue
      }
      const row = isOfItem ? { ...sentRow, ref: ref! } : sentRow
      const columns = Object.keys(row)
      // A file linked by its full path and by its place in the home is one link now.
      const twice = table === 'item_links' ? ' ON CONFLICT DO NOTHING' : ''
      db.prepare(
        `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})${twice}`
      ).run(...columns.map((column) => valueHere(table, column, row[column]!)))
    }
  }
  db.prepare(
    `UPDATE item_slack_intents SET desired_event = (SELECT COALESCE(MAX(id), 0) FROM item_events)
     WHERE item_uid = '' AND cycle = 0`
  ).run()
  db.exec(`CREATE TABLE IF NOT EXISTS item_old_numbers (bot_id TEXT, number INTEGER, uid TEXT NOT NULL,
    PRIMARY KEY (bot_id, number)) WITHOUT ROWID`)
  db.prepare('DELETE FROM item_old_numbers WHERE bot_id = ?').run(botId)
  for (const { number, uid } of oldNumbers) {
    db.prepare('INSERT OR IGNORE INTO item_old_numbers VALUES (?, ?, ?)').run(botId, number, uid)
  }
  db.exec(
    'CREATE TABLE IF NOT EXISTS item_moves (move_id TEXT PRIMARY KEY, ids TEXT NOT NULL) WITHOUT ROWID'
  )
  const moved: MovedItemIds = { ids, numbers, events }
  db.prepare('INSERT INTO item_moves VALUES (?, ?)').run(moveId, JSON.stringify(moved))
  return newest()
}

/** Once the bot is here: until then its question cards are still the old computer's, as one whose bot isn't
 *  there is given up for good. An open one is drawn again: its buttons name the question by its old number. */
export function openMovedCards(db: SyncDatabase, botId: string, hostId: string): void {
  db.prepare(
    `UPDATE item_slack_intents SET host_id = ?,
       acked_revision = CASE state WHEN 'open' THEN 0 ELSE acked_revision END
     WHERE bot_id = ? AND host_id <> ?`
  ).run(hostId, botId, hostId)
}
