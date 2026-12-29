import type { SessionSearchScope } from './session-search-engine-types'
import type { MessageRow } from './session-search-hit-ranking'
import {
  anySentenceEndExpression,
  everyWordExpression,
  sentenceEndExpression
} from './session-search-inner-words'
import { SESSION_SEARCH_MESSAGE_CANDIDATES } from './session-search-postings'
import {
  andMatchExpression,
  orMatchExpression,
  phraseMatchExpression,
  type SessionSearchMatchExpression,
  type SessionSearchQueryPlan
} from './session-search-query-planner'

// Far above any BM25 score, so one look's rows never mix with the next look's.
const LOOK_SCORE_GAP = 10_000

export type SearchRoutes = {
  match: (expression: SessionSearchMatchExpression) => MessageRow[]
  /** Rows holding the words inside longer ones, such as a file name inside a path. */
  matchInner: (words: readonly string[]) => MessageRow[]
  /** Both expressions already name their allowed columns, including any CJK shadows. */
  matchBeyond: (found: string, wider: string) => MessageRow[]
}

type Found = {
  rows: MessageRow[]
  route: 'phrase' | 'and' | 'or'
  /** A message writes out what was typed, so the spelling needs no repair. */
  written: boolean
}

/** Try phrase/AND for prose too, before common OR terms can crowd out an exact sentence. */
export function runSearchLooks(
  plan: SessionSearchQueryPlan,
  { match, matchInner, matchBeyond }: SearchRoutes,
  searchScope: SessionSearchScope
): Found {
  const tokens = plan.phrase
  const wider: MessageRow[][] = []
  // Single-token literals get an exact attempt before identifier expansion; single prose words go to OR.
  if (tokens.length > 1 || (tokens.length === 1 && plan.literal)) {
    const phrase = match(phraseMatchExpression(tokens, searchScope))
    if (phrase.length >= SESSION_SEARCH_MESSAGE_CANDIDATES) {
      return { rows: phrase, route: 'phrase', written: true }
    }
    wider.push(match(sentenceEndExpression(tokens, searchScope)))
    if (phrase.length > 0) {
      const inner = tokens.length === 1 ? matchInner(tokens) : []
      return { rows: inOrder([phrase, ...wider, inner]), route: 'phrase', written: true }
    }
    const all = tokens.length > 1 ? andMatchExpression(tokens, searchScope) : null
    const and = all ? match(all) : []
    const andEnds = all ? matchBeyond(all.scoped, everyWordExpression(tokens, searchScope)) : []
    if (and.length > 0) {
      return { rows: inOrder([...wider, and, andEnds]), route: 'and', written: true }
    }
    wider.push(andEnds, matchInner(tokens))
  }
  const written = wider.some((rows) => rows.length > 0)
  const any = orMatchExpression(plan.terms, searchScope)
  const or = match(any)
  const orEnds = matchBeyond(any.scoped, anySentenceEndExpression(plan.terms, searchScope))
  return { rows: inOrder([...wider, or, orEnds]), route: 'or', written }
}

/** Ranks each look's rows after those of the looks before it, and keeps a row where it came first. */
function inOrder(looks: readonly MessageRow[][]): MessageRow[] {
  const found = new Map<number, MessageRow>()
  let at = 0
  for (let i = 0; i < looks.length; i += 1) {
    const rows = looks[i]
    if (rows.length === 0) {
      continue
    }
    const penalty = at * LOOK_SCORE_GAP
    at += 1
    for (let j = 0; j < rows.length; j += 1) {
      const row = rows[j]
      if (!found.has(row.rowid)) {
        found.set(row.rowid, {
          rowid: row.rowid,
          session_row_id: row.session_row_id,
          role: row.role,
          ts: row.ts,
          score: row.score - penalty
        })
      }
    }
  }
  return [...found.values()]
}
