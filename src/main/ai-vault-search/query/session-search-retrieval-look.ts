import type { SessionSearchScope } from './session-search-engine-types'
import type { MessageRow } from './session-search-hit-ranking'
import { sentenceEndExpression } from './session-search-inner-words'
import { SESSION_SEARCH_MESSAGE_CANDIDATES } from './session-search-postings'
import {
  andMatchExpression,
  orMatchExpression,
  phraseMatchExpression,
  scopedExpression,
  type SessionSearchMatchExpression,
  type SessionSearchQueryPlan
} from './session-search-query-planner'

// Far above any BM25 score, so one look's rows never mix with the next look's.
const LOOK_SCORE_GAP = 10_000

export type SearchRoutes = {
  match: (expression: SessionSearchMatchExpression) => MessageRow[]
  /** Rows holding the words inside longer ones, such as a file name inside a path. */
  matchInner: (words: readonly string[]) => MessageRow[]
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
  { match, matchInner }: SearchRoutes,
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
    const sentenceEnd = sentenceEndExpression(tokens)
    if (sentenceEnd) {
      wider.push(
        match({
          match: sentenceEnd,
          scoped: scopedExpression(searchScope, sentenceEnd),
          cjk: false
        })
      )
    }
    if (phrase.length > 0) {
      const inner = tokens.length === 1 ? matchInner(tokens) : []
      return { rows: inOrder([phrase, ...wider, inner]), route: 'phrase', written: true }
    }
    const and = tokens.length > 1 ? match(andMatchExpression(tokens, searchScope)) : []
    if (and.length > 0) {
      return { rows: inOrder([...wider, and]), route: 'and', written: true }
    }
    wider.push(matchInner(tokens))
  }
  const written = wider.some((rows) => rows.length > 0)
  return {
    rows: inOrder([...wider, match(orMatchExpression(plan.terms, searchScope))]),
    route: 'or',
    written
  }
}

/** Ranks each look's rows after those of the looks before it, and keeps a row where it came first. */
function inOrder(looks: readonly MessageRow[][]): MessageRow[] {
  const found = new Map<number, MessageRow>()
  looks
    .filter((rows) => rows.length > 0)
    .forEach((rows, at) => {
      for (const row of rows) {
        if (!found.has(row.rowid)) {
          found.set(row.rowid, { ...row, score: row.score - at * LOOK_SCORE_GAP })
        }
      }
    })
  return [...found.values()]
}
