import {
  cjkRunToFtsExpression,
  hasCjkText,
  splitMixedCjkToken
} from '../storage/session-search-cjk-segmentation'
import type { MessageRow, SessionRow } from './session-search-hit-ranking'
import { quoteFtsTerm, type SessionSearchQueryPlan } from './session-search-query-planner'
import {
  SESSION_SEARCH_MESSAGE_CANDIDATES,
  type SessionSearchFtsTable
} from './session-search-postings'

export type CjkMatchIn = (expression: string, table: SessionSearchFtsTable) => MessageRow[]

export type CjkRetrieved = {
  sessions: SessionRow[]
  rows: MessageRow[]
  incomplete: boolean
  route: 'phrase' | 'and' | 'or'
  plan: SessionSearchQueryPlan
}

/** Retrieve CJK and mixed-script queries while keeping each contiguous CJK run atomic. */
export function runCjkSearch(
  plan: SessionSearchQueryPlan,
  matchTable: CjkMatchIn,
  isExhausted: () => boolean,
  sessionsFor: (rows: MessageRow[]) => SessionRow[]
): CjkRetrieved {
  let incomplete = false
  const matchIn: CjkMatchIn = (expression, table) => {
    const rows = matchTable(expression, table)
    incomplete ||= rows.length >= SESSION_SEARCH_MESSAGE_CANDIDATES
    return rows
  }
  const tokens = plan.phrase
  const allPureCjk = tokens.every((token) => {
    if (!hasCjkText(token)) {
      return false
    }
    const split = splitMixedCjkToken(token)
    return split.nonCjkParts.length === 0 && split.cjkRuns.length === 1
  })
  if (allPureCjk) {
    const expressions = tokens.map(cjkRunToFtsExpression)
    const andRows = matchIn(expressions.join(' AND '), 'messages_cjk_fts')
    if (andRows.length > 0 || expressions.length === 1) {
      return {
        sessions: sessionsFor(andRows),
        rows: andRows,
        incomplete: incomplete || isExhausted(),
        route: expressions.length === 1 ? 'phrase' : 'and',
        plan
      }
    }
    // Fallback OR operates only between independent query tokens, never inside a CJK run's bigrams.
    const orRows = matchIn(expressions.join(' OR '), 'messages_cjk_fts')
    return {
      sessions: sessionsFor(orRows),
      rows: orRows,
      incomplete: incomplete || isExhausted(),
      route: 'or',
      plan
    }
  }

  const tokenSets = tokens.map((token) => matchCjkOrMixedToken(token, matchIn))
  const andRows = intersectMessageRows(tokenSets)
  if (andRows.length > 0 || tokens.length === 1) {
    return {
      sessions: sessionsFor(andRows),
      rows: andRows,
      incomplete: incomplete || isExhausted(),
      route: tokens.length === 1 ? 'phrase' : 'and',
      plan
    }
  }
  const orRows = unionMessageRows(tokenSets)
  return {
    sessions: sessionsFor(orRows),
    rows: orRows,
    incomplete: incomplete || isExhausted(),
    route: 'or',
    plan
  }
}

function matchCjkOrMixedToken(token: string, matchIn: CjkMatchIn): MessageRow[] {
  if (!hasCjkText(token)) {
    return matchIn(quoteFtsTerm(token), 'messages_fts')
  }
  const { cjkRuns, nonCjkParts } = splitMixedCjkToken(token)
  const cjkExpr = cjkRuns.map(cjkRunToFtsExpression).join(' AND ')
  if (nonCjkParts.length === 0) {
    return matchIn(cjkExpr, 'messages_cjk_fts')
  }
  // Preserve exact mixed-script matches (e.g. 修复api) alongside split CJK + ASCII matches (修复 api / 需要修复api超时).
  const exactRows = matchIn(quoteFtsTerm(token), 'messages_fts')
  const asciiExpr = nonCjkParts.map(quoteFtsTerm).join(' AND ')
  const cjkAndAsciiRows = matchIn(`${cjkExpr} AND ${asciiExpr}`, 'messages_cjk_fts')
  const crossTableRows = intersectMessageRows([
    matchIn(cjkExpr, 'messages_cjk_fts'),
    matchIn(asciiExpr, 'messages_fts')
  ])
  return unionMessageRows([exactRows, cjkAndAsciiRows, crossTableRows])
}

function intersectMessageRows(sets: readonly (readonly MessageRow[])[]): MessageRow[] {
  if (sets.length === 0) {
    return []
  }
  const combined = new Map<number, MessageRow>()
  for (const row of sets[0]!) {
    combined.set(row.rowid, { ...row })
  }
  for (let i = 1; i < sets.length; i += 1) {
    if (combined.size === 0) {
      return []
    }
    const next = new Map<number, MessageRow>()
    for (const row of sets[i]!) {
      const existing = combined.get(row.rowid)
      if (existing) {
        next.set(row.rowid, { ...existing, score: existing.score + row.score })
      }
    }
    combined.clear()
    for (const [rowid, row] of next) {
      combined.set(rowid, row)
    }
  }
  return [...combined.values()]
}

function unionMessageRows(sets: readonly (readonly MessageRow[])[]): MessageRow[] {
  const combined = new Map<number, MessageRow>()
  for (const rows of sets) {
    for (const row of rows) {
      const existing = combined.get(row.rowid)
      if (existing) {
        existing.score += row.score
      } else {
        combined.set(row.rowid, { ...row })
      }
    }
  }
  return [...combined.values()]
}
