import type { SessionSearchScope } from './session-search-engine-types'
import { identifierShadowTerms } from '../storage/session-search-identifier-split'
import {
  CJK_SHADOW_SEPARATOR,
  INDEX_TOKEN,
  cjkShadowTokens,
  hasCjk
} from '../storage/session-search-cjk'

const STOP_WORDS = new Set(
  (
    'a an and are as at be but by for from how i if in into is it its of on or that the this to ' +
    'was were what when where which who why with you your we my me do does did not no can could ' +
    'should would about our us they them there their has have had been being so such then than ' +
    "these those there's im ive dont"
  ).split(' ')
)
const MAX_BODY_TERMS = 48
const MAX_TERMS = 64
// Bound phrase fan-out from long CJK pastes; longer tokens keep exact-token matching.
const MAX_TOKEN_SHADOW = 32
const MAX_EXPRESSION_SHADOW = 64

const LITERAL_PATTERN =
  /[A-Za-z0-9_]*[a-z][A-Z][A-Za-z0-9_]*|\b[A-Z][A-Z0-9]{2,}(_[A-Z0-9]+)+\b|\b\w{2,}[._]\w{2,}\b|\b[\w.-]+\/[\w/.-]+\b|\b\w+\.(ts|tsx|js|jsx|py|rs|go|json|md|sh|yml|yaml|toml|c|cc|h|java|sql)\b|#\d{3,}|\b[A-Z]{2,6}-\d{2,}\b|[(){};=]|::|->|--\w|\b(Error|Exception|Traceback|error:|warning:)\b/
const QUOTED = /"[^"]{3,}"|'[^']{3,}'/

export type SessionSearchQueryPlan = {
  literal: boolean
  /** The query exceeded the body-term limit, so trailing tokens were dropped. */
  truncated: boolean
  /** Deduplicated OR terms, including identifier pieces. */
  terms: string[]
  /** Tokens for OR expansion; prose drops stop words unless fewer than two terms remain. */
  body: string[]
  /** Preserve stop words for phrase/AND matching because unicode61 indexes them. */
  phrase: string[]
}

export function isLiteralQuery(query: string): boolean {
  return QUOTED.test(query) || LITERAL_PATTERN.test(query)
}

export function indexTokens(query: string, limit = Number.POSITIVE_INFINITY): string[] {
  const out: string[] = []
  for (const match of query.matchAll(INDEX_TOKEN)) {
    const token = match[0]
    // Ignore punctuation-only tokens even though FTS5 indexes them.
    if (/[\p{L}\p{N}\p{Co}]/u.test(token)) {
      out.push(token)
      if (out.length >= limit) {
        break
      }
    }
  }
  return out
}

/** Typo repair preserves the original literal mode so replanning cannot silently drop stop words. */
export function planSessionSearchQuery(
  query: string,
  literal = isLiteralQuery(query)
): SessionSearchQueryPlan {
  // Read one extra token to distinguish an exact fit from truncation.
  // The separator is a shadow-only token; searching it would match every CJK row.
  const overCap = indexTokens(query.replaceAll(CJK_SHADOW_SEPARATOR, ' '), MAX_BODY_TERMS + 1)
  const truncated = overCap.length > MAX_BODY_TERMS
  const raw = overCap.slice(0, MAX_BODY_TERMS)
  let body = literal ? raw : raw.filter((token) => !STOP_WORDS.has(token.toLowerCase()))
  if (body.length < 2) {
    body = raw
  }
  const terms = [...new Set(body)]
  const extra: string[] = []
  for (const term of terms) {
    // CJK terms match through their shadow; a bare ASCII piece would widen 浙小智API to any api.
    if (hasCjk(term)) {
      continue
    }
    for (const piece of identifierShadowTerms(term, 12)) {
      if (!terms.includes(piece) && !STOP_WORDS.has(piece) && !extra.includes(piece)) {
        extra.push(piece)
      }
    }
  }
  return {
    literal,
    truncated,
    terms: [...terms, ...extra].slice(0, MAX_TERMS),
    body: body.slice(0, MAX_BODY_TERMS),
    phrase: raw
  }
}

// Quote terms so punctuation is searched literally rather than parsed as FTS syntax.
export function quoteFtsTerm(term: string): string {
  return `"${term.replaceAll('"', '""')}"`
}

/** Match CJK terms as substrings of an indexed run; other terms stay exact tokens. */
function termExpressions(terms: readonly string[]): string[] {
  let budget = MAX_EXPRESSION_SHADOW
  return terms.map((term) => {
    const shadow = hasCjk(term) ? cjkShadowTokens(term) : []
    if (shadow.length === 0 || (shadow.length === 1 && shadow[0] === term)) {
      return quoteFtsTerm(term)
    }
    if (shadow.length > Math.min(MAX_TOKEN_SHADOW, budget)) {
      budget = 0
      return quoteFtsTerm(term)
    }
    budget -= shadow.length
    // A lone NFC letter also matches prose; longer phrases stay in identifiers, where separators
    // stop them spanning one-letter prose tokens.
    const substring =
      shadow.length === 1
        ? quoteFtsTerm(shadow[0]!)
        : `identifiers: ${quoteFtsTerm(shadow.join(' '))}`
    return `(${quoteFtsTerm(term)} OR ${substring})`
  })
}

export function phraseExpression(terms: readonly string[]): string {
  return terms.length === 1 ? termExpressions(terms)[0]! : quoteFtsTerm(terms.join(' '))
}

export function andExpression(terms: readonly string[]): string {
  return termExpressions(terms).join(' AND ')
}

export function orExpression(terms: readonly string[]): string {
  return termExpressions(terms).join(' OR ')
}

const CONVERSATION_COLUMNS = '{user_text assistant_text}'
// CJK substring matches live in identifiers, shadowed from conversation text only.
const CONVERSATION_CJK_COLUMNS = '{user_text assistant_text identifiers}'

// Parenthesize the expression so the column filter applies to every term.
export function scopedExpression(scope: SessionSearchScope, expression: string): string {
  if (scope === 'all') {
    return expression
  }
  return `${hasCjk(expression) ? CONVERSATION_CJK_COLUMNS : CONVERSATION_COLUMNS}: (${expression})`
}
