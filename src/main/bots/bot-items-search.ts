// Item search's pure parts: the FTS5 expression a query becomes, which of the index's two matchers it
// needs, how hits rank across items, and the snippet a hit shows. No database, so a test pins all of it.
import { phraseExpression } from '../ai-vault-search/query/session-search-query-planner'

/** trigram matches a phrase of three characters or more; a shorter one scans the index's bodies instead. */
export const ITEM_SEARCH_TRIGRAM_CHARS = 3

/** bm25 is a double whose smallest useful value is not near zero: FTS5 clamps a negative idf (a term in
 *  half the rows or more, common in a small ledger) to 1e-6. Scaled by this, those scores still rank
 *  above zero and a whole page fits in a cursor's integer, while no realistic query comes near an
 *  overflow: 200 characters of trigrams against an idf under 20 stays below 1e13. */
export const ITEM_SEARCH_SCORE_SCALE = 1_000_000_000

/** The query as searched: one line, runs of whitespace as one space, so a pasted block still matches. */
export function itemSearchWords(query: string): string {
  return query.replace(/\s+/g, ' ').trim()
}

/** Characters, not UTF-16 units: SQLite's trigram counts them the same way. */
export function itemSearchChars(query: string): number {
  return [...query].length
}

/** A query trigram can't express: it has too few characters to make one of. */
export function itemSearchIsShort(words: string): boolean {
  return itemSearchChars(words) < ITEM_SEARCH_TRIGRAM_CHARS
}

/** The whole query as one phrase: punctuation stays literal, a quote escapes, `PR #127` keeps its space. */
export function itemSearchExpression(words: string): string {
  return phraseExpression([words])
}

/** One row the index matched: an item's own fields (`event` null) or one event's prose. */
export type ItemSearchDoc = { uid: string; number: number; event: number | null; score: number }

export type ItemSearchEventHit = { event: number; score: number }

/** One item a search found, its best score among its matched rows, and its best matched events. */
export type ItemSearchItemHit = {
  uid: string
  number: number
  score: number
  events: ItemSearchEventHit[]
}

export type ItemSearchCursor = { score: number; number: number }

/** Everything from one item onward: the last item of the page before. */
export function itemSearchCursor({ score, number }: ItemSearchCursor): string {
  return `s${score}:${number}`
}

/** The page a search shows: one row per item, best score first and number as the tiebreak, so a page
 *  never repeats or skips an item while the corpus stands still. */
export function rankItemSearchDocs(
  docs: readonly ItemSearchDoc[],
  { limit, cursor, hitEvents }: { limit: number; cursor?: ItemSearchCursor; hitEvents: number }
): { ranked: ItemSearchItemHit[]; more: boolean } {
  const byItem = new Map<string, ItemSearchItemHit>()
  for (const doc of docs) {
    const held = byItem.get(doc.uid) ?? {
      uid: doc.uid,
      number: doc.number,
      score: doc.score,
      events: []
    }
    held.score = Math.max(held.score, doc.score)
    if (doc.event !== null) {
      held.events.push({ event: doc.event, score: doc.score })
    }
    byItem.set(doc.uid, held)
  }
  const ranked = [...byItem.values()]
  for (const item of ranked) {
    item.events = item.events
      .sort((a, b) => b.score - a.score || b.event - a.event)
      .slice(0, hitEvents)
  }
  const page = ranked
    .filter(
      (item) =>
        !cursor ||
        item.score < cursor.score ||
        (item.score === cursor.score && item.number < cursor.number)
    )
    .sort((a, b) => b.score - a.score || b.number - a.number)
  return { ranked: page.slice(0, limit), more: page.length > limit }
}

const SNIPPET_AROUND = 34

/** What a hit shows: the query's own words inside a little of what surrounds them. FTS5's `snippet()` is no
 *  use under trigram — its tokens are three characters, so it highlights three characters and no more. */
export function itemSearchSnippet(body: string, query: string, around = SNIPPET_AROUND): string {
  const at = body.toLowerCase().indexOf(query.toLowerCase())
  if (at === -1) {
    return `…${oneLine(body.slice(0, around * 2))}…`
  }
  const before = oneLine(body.slice(Math.max(0, at - around), at)).trimStart()
  const after = oneLine(body.slice(at + query.length, at + query.length + around)).trimEnd()
  const end = at + query.length + around
  return `${at > around ? '…' : ''}${before}【${oneLine(body.slice(at, at + query.length))}】${after}${end < body.length ? '…' : ''}`
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ')
}
