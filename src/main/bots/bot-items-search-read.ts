// Item search's reads: the index rows a query reaches in this bot's scope, the items they belong to, and
// the prose each hit shows. One store call, so its SQL sits together.
import type SyncDatabase from '../sqlite/sync-database'
import {
  BOT_ITEM_LIMITS,
  type BotItemLinkKind,
  type BotItemStatus
} from '../../shared/bots/bot-items'
import type { BotItemRecord } from './bot-items-schema'
import { integer, itemRecordOf, optionalInteger, optionalText, text } from './bot-items-rows'
import {
  ITEM_SEARCH_SCORE_SCALE,
  itemSearchExpression,
  itemSearchIsShort,
  itemSearchSnippet,
  rankItemSearchDocs,
  type ItemSearchCursor,
  type ItemSearchDoc,
  type ItemSearchItemHit
} from './bot-items-search'

export type BotItemSearchQuery = {
  botId: string
  query: string
  statuses: readonly BotItemStatus[]
  /** Only these chats' items. */
  chatIds?: readonly string[]
  /** Only items linking this: `item search --link`. */
  link?: { kind: BotItemLinkKind; ref: string }
  limit: number
  /** The last item of the previous page. */
  cursor?: ItemSearchCursor
  /** The items alone: no hit comments read, so a search of many items stays one query. */
  itemsOnly?: boolean
}

/** One hit event as a search shows it: how it matched, and its prose around the query. */
export type BotItemSearchEventHit = {
  eventId: number
  kind: string
  createdAt: number
  snippet: string
}

export type BotItemSearchMatch = {
  itemUid: string
  score: number
  events: BotItemSearchEventHit[]
}

export type BotItemSearchHits = {
  /** The matched items, best first: the page, in the order `matches` names them. */
  items: BotItemRecord[]
  matches: BotItemSearchMatch[]
  more: boolean
}

/** The page a query reaches: its items in rank order, and each one's events that matched. */
export function readItemSearch(
  db: SyncDatabase,
  words: string,
  query: BotItemSearchQuery
): BotItemSearchHits {
  const { ranked, more } = rankItemSearchDocs(searchDocs(db, words, query), {
    limit: query.limit,
    ...(query.cursor ? { cursor: query.cursor } : {}),
    hitEvents: BOT_ITEM_LIMITS.searchHitEvents
  })
  const events = query.itemsOnly ? new Map() : searchSnippets(db, ranked, words)
  return {
    items: searchItems(
      db,
      ranked.map((hit) => hit.uid)
    ),
    matches: ranked.map((hit) => ({
      itemUid: hit.uid,
      score: hit.score,
      events: hit.events.flatMap((event) => events.get(event.event) ?? [])
    })),
    more
  }
}

/** Every row of the index the query reaches in this bot's scope, item rows and event rows alike. */
function searchDocs(db: SyncDatabase, words: string, query: BotItemSearchQuery): ItemSearchDoc[] {
  // trigram can't make a token of one or two characters, so those scan the bodies the index keeps.
  const short = itemSearchIsShort(words)
  const chat = query.chatIds ? ' AND items.chat_id IN (SELECT value FROM json_each(?))' : ''
  const link = query.link
    ? ' AND items.uid IN (SELECT item_uid FROM item_links WHERE kind = ? AND ref = ?)'
    : ''
  return db
    .prepare(
      `SELECT item_search.item_uid AS uid, item_search.event_id AS event, items.number AS number,
              ${short ? '0' : `CAST(-bm25(item_search) * ${ITEM_SEARCH_SCORE_SCALE} AS INTEGER)`} AS score
         FROM item_search
         JOIN items ON items.uid = item_search.item_uid
        WHERE ${short ? 'instr(lower(item_search.body), lower(?)) > 0' : 'item_search MATCH ?'}
          AND items.owner_bot_id = ?
          AND items.status IN (SELECT value FROM json_each(?))${chat}${link}`
    )
    .all(
      short ? words : itemSearchExpression(words),
      query.botId,
      JSON.stringify(query.statuses),
      ...(query.chatIds ? [JSON.stringify(query.chatIds)] : []),
      ...(query.link ? [query.link.kind, query.link.ref] : [])
    )
    .map((row) => ({
      uid: text(row, 'uid'),
      number: integer(row, 'number'),
      event: optionalInteger(row, 'event'),
      score: integer(row, 'score')
    }))
}

/** The page's items in the order the search ranked them. */
function searchItems(db: SyncDatabase, uids: readonly string[]): BotItemRecord[] {
  if (uids.length === 0) {
    return []
  }
  const byUid = new Map(
    db
      .prepare('SELECT * FROM items WHERE uid IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(uids))
      .map(itemRecordOf)
      .map((item) => [item.uid, item])
  )
  return uids.flatMap((uid) => byUid.get(uid) ?? [])
}

/** Each hit event's own prose cut around the query: the page's events, so one read. */
function searchSnippets(
  db: SyncDatabase,
  ranked: readonly ItemSearchItemHit[],
  words: string
): Map<number, BotItemSearchEventHit> {
  const snippets = new Map<number, BotItemSearchEventHit>()
  const ids = ranked.flatMap((hit) => hit.events.map((event) => event.event))
  if (ids.length === 0) {
    return snippets
  }
  for (const row of db
    .prepare(
      `SELECT id, kind, created_at, json_extract(data, '$.text') AS text,
              json_extract(data, '$.note') AS note
         FROM item_events WHERE id IN (SELECT value FROM json_each(?))`
    )
    .all(JSON.stringify(ids))) {
    const kind = text(row, 'kind')
    const body =
      (kind === 'commented' ? optionalText(row, 'text') : optionalText(row, 'note')) ?? ''
    const eventId = integer(row, 'id')
    snippets.set(eventId, {
      eventId,
      kind,
      createdAt: integer(row, 'created_at'),
      snippet: itemSearchSnippet(body, words)
    })
  }
  return snippets
}
