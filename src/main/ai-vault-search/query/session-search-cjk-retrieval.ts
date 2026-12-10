import {
  cjkRunToFtsExpression,
  hasCjkText,
  splitMixedCjkToken
} from '../storage/session-search-cjk-segmentation'
import type { MessageRow } from './session-search-hit-ranking'
import { quoteFtsTerm, type SessionSearchQueryPlan } from './session-search-query-planner'
import type { SessionSearchFtsTable } from './session-search-postings'

export type CjkMatchIn = (expression: string, table: SessionSearchFtsTable) => MessageRow[]

function isPureCjkToken(token: string): boolean {
  if (!hasCjkText(token)) {
    return false
  }
  const split = splitMixedCjkToken(token)
  return split.nonCjkParts.length === 0 && split.cjkRuns.length === 1 && split.cjkRuns[0] === token
}

/** Try exact/AND CJK matching first; returns null when no exact/AND rows match and OR fallback is eligible. */
export function matchCjkExactOrAnd(
  plan: SessionSearchQueryPlan,
  matchIn: CjkMatchIn
): { rows: MessageRow[]; route: 'phrase' | 'and' } | null {
  const tokens = plan.phrase
  if (tokens.length === 0) {
    return null
  }
  if (tokens.every(isPureCjkToken)) {
    const expressions = tokens.map(cjkRunToFtsExpression)
    const rows = matchIn(expressions.join(' AND '), 'messages_cjk_fts')
    if (rows.length > 0) {
      return { rows, route: expressions.length === 1 ? 'phrase' : 'and' }
    }
    return null
  }
  const tokenSets = tokens.map((token) => matchCjkOrMixedToken(token, matchIn))
  const rows = intersectMessageRows(tokenSets)
  if (rows.length > 0) {
    return { rows, route: tokens.length === 1 ? 'phrase' : 'and' }
  }
  return null
}

/** Fallback OR across planned terms (with identifier pieces and without stop words), keeping each CJK run atomic. */
export function matchCjkOrFallback(
  plan: SessionSearchQueryPlan,
  matchIn: CjkMatchIn
): MessageRow[] {
  // Single pure-CJK run already failed exact phrase matching; never split its bigrams into OR.
  if (plan.phrase.length === 1 && isPureCjkToken(plan.phrase[0]!)) {
    return []
  }
  const terms = plan.terms
  if (terms.length === 0) {
    return []
  }
  if (terms.every(isPureCjkToken)) {
    if (terms.length === 1) {
      return []
    }
    const expressions = terms.map(cjkRunToFtsExpression)
    return matchIn(expressions.join(' OR '), 'messages_cjk_fts')
  }
  const sets = terms.map((term) => matchCjkOrMixedToken(term, matchIn))
  return unionMessageRows(sets)
}

function matchCjkOrMixedToken(token: string, matchIn: CjkMatchIn): MessageRow[] {
  if (!hasCjkText(token)) {
    return matchIn(quoteFtsTerm(token), 'messages_fts')
  }
  const { cjkRuns, nonCjkParts } = splitMixedCjkToken(token)
  const cjkExpr = cjkRuns.map(cjkRunToFtsExpression).join(' AND ')
  if (nonCjkParts.length === 0) {
    // Punctuation-bearing CJK tokens (e.g. 中文-, /中文) keep an exact messages_fts probe alongside CJK bigrams.
    if (cjkRuns.length === 1 && cjkRuns[0] === token) {
      return matchIn(cjkExpr, 'messages_cjk_fts')
    }
    const exactRows = matchIn(quoteFtsTerm(token), 'messages_fts')
    const cjkRows = matchIn(cjkExpr, 'messages_cjk_fts')
    return unionMessageRows([exactRows, cjkRows])
  }
  // Preserve exact mixed-script matches (e.g. 修复api) alongside split CJK + non-CJK matches (修复 api / 需要修复api超时).
  const exactRows = matchIn(quoteFtsTerm(token), 'messages_fts')
  const nonCjkExpr = nonCjkParts.map(quoteFtsTerm).join(' AND ')
  const cjkAndNonCjkRows = matchIn(`${cjkExpr} AND ${nonCjkExpr}`, 'messages_cjk_fts')
  const crossTableRows = intersectMessageRows([
    matchIn(cjkExpr, 'messages_cjk_fts'),
    matchIn(nonCjkExpr, 'messages_fts')
  ])
  return unionMessageRows([exactRows, cjkAndNonCjkRows, crossTableRows])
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
