import type { SessionSearchScope } from './session-search-engine-types'
import { identifierShadowTerms } from '../storage/session-search-identifier-split'
import {
  CJK_SPLIT_HANGUL,
  cjkQueryParts,
  CJK_TOKEN_SEPARATOR,
  couldMatchSplitHangul,
  hasCjk
} from '../storage/session-search-cjk'

// Roughly the characters SQLite keeps inside one token: keep in step with TOKENIZER in session-search-schema.ts.
const INDEX_TOKEN = /[\p{L}\p{N}\p{M}\p{Co}_./+-]+/gu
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

const LITERAL_PATTERN =
  /[A-Za-z0-9_]*[a-z][A-Z][A-Za-z0-9_]*|\b[A-Z][A-Z0-9]{2,}(_[A-Z0-9]+)+\b|\b\w{2,}[._]\w{2,}\b|\b[\w.-]+\/[\w/.-]+\b|\b\w+\.(ts|tsx|js|jsx|py|rs|go|json|md|sh|yml|yaml|toml|c|cc|h|java|sql)\b|#\d{3,}|\b[A-Z]{2,6}-\d{2,}\b|[(){};=]|::|->|--\w|\b(Error|Exception|Traceback|error:|warning:)\b/
const QUOTED = /"[^"]{3,}"|'[^']{3,}'/

// The pieces of a name like MCPServer are common words, whose newer messages would crowd out the name.
const ACRONYM_NAME = /^[A-Z]{2,}[a-z]{2}[a-z0-9]*$/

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
  const overCap = indexTokens(query, MAX_BODY_TERMS + 1)
  const truncated = overCap.length > MAX_BODY_TERMS
  const raw = overCap.slice(0, MAX_BODY_TERMS)
  let body = literal ? raw : raw.filter((token) => !STOP_WORDS.has(token.toLowerCase()))
  if (body.length < 2) {
    body = raw
  }
  const terms = [...new Set(body)]
  const extra: string[] = []
  for (const term of terms) {
    // Mixed CJK+ASCII tokens are searched as anchored CJK shadow phrases; splitting ASCII pieces would widen e.g. "API\u53E3" to any "api" hit.
    if (hasCjk(term) || ACRONYM_NAME.test(term)) {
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

export function phraseExpression(terms: readonly string[]): string {
  return quoteFtsTerm(terms.join(' '))
}

export function andExpression(terms: readonly string[]): string {
  return terms.map(quoteFtsTerm).join(' AND ')
}

export function orExpression(terms: readonly string[]): string {
  return terms.map(quoteFtsTerm).join(' OR ')
}

const PROSE_COLUMNS = '{user_text assistant_text tool_text}'
const CONVERSATION_COLUMNS = '{user_text assistant_text}'
const CONVERSATION_CJK_COLUMNS = '{user_text assistant_text identifiers}'

export type SessionSearchMatchExpression = {
  match: string
  scoped: string
  cjk: boolean
}

function formatCjkPart(text: string, prefix: boolean): string {
  return prefix ? `${quoteFtsTerm(text)}*` : quoteFtsTerm(text)
}

/** Build an FTS5 match expression for a single term, expanding CJK substrings into identifiers without widening non-CJK terms. */
export function termMatchExpression(term: string, scope: SessionSearchScope): string {
  if (term.includes(CJK_TOKEN_SEPARATOR)) {
    return `${scope === 'all' ? PROSE_COLUMNS : CONVERSATION_COLUMNS}: ${quoteFtsTerm(term)}`
  }
  if (!hasCjk(term)) {
    const quoted = quoteFtsTerm(term)
    return scope === 'all' ? quoted : `${CONVERSATION_COLUMNS}: ${quoted}`
  }
  const parts = cjkQueryParts(term)
  const shadow =
    parts.kind === 'shadow-phrase'
      ? parts.parts.map((part) => formatCjkPart(part.text, part.prefix)).join(' + ')
      : formatCjkPart(parts.value, parts.kind === 'prefix')
  if (couldMatchSplitHangul(term, term)) {
    // Keep genuine jamo, including raw hits in installations still awaiting repair.
    const raw = parts.kind === 'shadow-phrase' ? quoteFtsTerm(term) : shadow
    const prose = scope === 'all' ? raw : `${CONVERSATION_COLUMNS}: ${raw}`
    return `((${prose} NOT identifiers: ${quoteFtsTerm(CJK_SPLIT_HANGUL)}) OR identifiers: (${shadow}))`
  }
  if (parts.kind !== 'shadow-phrase') {
    return scope === 'all' ? shadow : `${CONVERSATION_CJK_COLUMNS}: ${shadow}`
  }
  const verbatim = quoteFtsTerm(term)
  const prose = scope === 'all' ? verbatim : `${CONVERSATION_COLUMNS}: ${verbatim}`
  return `(${prose} OR identifiers: (${shadow}))`
}

export function phraseMatchExpression(
  terms: readonly string[],
  scope: SessionSearchScope
): SessionSearchMatchExpression {
  if (terms.length === 1) {
    const term = terms[0]!
    return {
      match: termMatchExpression(term, 'all'),
      scoped: termMatchExpression(term, scope),
      cjk: hasCjk(term)
    }
  }
  const expression = phraseExpression(terms)
  // Overlapping CJK bigrams in one shadow are not separate words in a phrase.
  const adjacentCjk = terms.some((term, i) => i > 0 && hasCjk(term) && hasCjk(terms[i - 1]!))
  const proseOnly = adjacentCjk || terms.some((term) => term.includes(CJK_TOKEN_SEPARATOR))
  if (couldMatchSplitHangul(terms[0] ?? '', terms.at(-1) ?? '')) {
    const guard = `NOT identifiers: ${quoteFtsTerm(CJK_SPLIT_HANGUL)}`
    const prose = `(${PROSE_COLUMNS}: ${expression} ${guard})`
    const match = proseOnly ? prose : `(${prose} OR identifiers: ${expression})`
    return {
      match,
      scoped: scope === 'all' ? match : `(${CONVERSATION_COLUMNS}: ${expression} ${guard})`,
      cjk: true
    }
  }
  const match = proseOnly ? `${PROSE_COLUMNS}: ${expression}` : expression
  return {
    match,
    scoped: scope === 'all' ? match : scopedExpression(scope, expression),
    cjk: false
  }
}

export function andMatchExpression(
  terms: readonly string[],
  scope: SessionSearchScope
): SessionSearchMatchExpression {
  return {
    match: terms.map((term) => termMatchExpression(term, 'all')).join(' AND '),
    scoped: terms.map((term) => termMatchExpression(term, scope)).join(' AND '),
    cjk: terms.some(hasCjk)
  }
}

export function orMatchExpression(
  terms: readonly string[],
  scope: SessionSearchScope
): SessionSearchMatchExpression {
  return {
    match: terms.map((term) => termMatchExpression(term, 'all')).join(' OR '),
    scoped: terms.map((term) => termMatchExpression(term, scope)).join(' OR '),
    cjk: terms.some(hasCjk)
  }
}

// Parenthesize the expression so the column filter applies to every term.
export function scopedExpression(scope: SessionSearchScope, expression: string): string {
  return scope === 'all' ? expression : `${CONVERSATION_COLUMNS}: (${expression})`
}
