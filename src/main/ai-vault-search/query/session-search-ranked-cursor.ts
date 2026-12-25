import { SessionSearchCursorError } from './session-search-page-cursor'
import { SESSION_SEARCH_MESSAGE_CANDIDATES } from './session-search-postings'
import { AI_VAULT_SEARCH_NAMED_SESSIONS_MAX } from '../../../shared/ai-vault/search/ai-vault-search-title-match'
import { isPlainRecord } from '../../../shared/validation/plain-record'

export const SESSION_SEARCH_MAX_CANDIDATES = 600
// Text hits fold every distinct session among the admitted message rows, title matches and named sessions before the candidate slice.
const MAX_DUPLICATE_COUNT =
  SESSION_SEARCH_MAX_CANDIDATES +
  SESSION_SEARCH_MESSAGE_CANDIDATES +
  AI_VAULT_SEARCH_NAMED_SESSIONS_MAX
const PREFIX = 'ss2.'
const MAX_CURSOR_CHARS = 256 * 1024

type RankedCursorRoute = 'phrase' | 'and' | 'or' | 'typo+phrase' | 'typo+and' | 'typo+or'
const VALID_ROUTES: ReadonlySet<string> = new Set<RankedCursorRoute>([
  'phrase',
  'and',
  'or',
  'typo+phrase',
  'typo+and',
  'typo+or'
])

export type SessionSearchFrozenHit = {
  s: number
  m: number | null
  score: number
  d: number
}

export type SessionSearchRankedCursor = {
  v: 2
  i: string
  g: number
  r: number
  k: string
  /** Optional placement fingerprint; mismatches reject as stale-generation to restart pagination. */
  p?: string
  o: number
  hits: SessionSearchFrozenHit[]
  retrieval: {
    route: RankedCursorRoute
    plan: {
      literal: boolean
      truncated: boolean
      terms: string[]
      body: string[]
      phrase: string[]
    }
    repairedTerms?: string[]
  } | null
  incomplete: boolean
  queryTruncated: boolean
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function parseTokens(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 64) {
    return null
  }
  for (const item of value) {
    if (typeof item !== 'string' || item.length > 512) {
      return null
    }
  }
  return value.slice()
}

function parseHit(value: unknown): SessionSearchFrozenHit | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const { s, m, score, d } = value
  if (
    !isPositiveSafeInt(s) ||
    (m !== null && !isPositiveSafeInt(m)) ||
    typeof score !== 'number' ||
    !Number.isFinite(score) ||
    !isPositiveSafeInt(d) ||
    d > MAX_DUPLICATE_COUNT
  ) {
    return null
  }
  return { s, m, score, d }
}

function parseRetrieval(value: unknown): SessionSearchRankedCursor['retrieval'] | undefined {
  if (value === null) {
    return null
  }
  if (!isPlainRecord(value) || typeof value.route !== 'string' || !VALID_ROUTES.has(value.route)) {
    return undefined
  }
  if (!isPlainRecord(value.plan)) {
    return undefined
  }
  const { literal, truncated } = value.plan
  if (typeof literal !== 'boolean' || typeof truncated !== 'boolean') {
    return undefined
  }
  const terms = parseTokens(value.plan.terms)
  const body = parseTokens(value.plan.body)
  const phrase = parseTokens(value.plan.phrase)
  if (!terms || !body || !phrase) {
    return undefined
  }
  let repairedTerms: string[] | undefined
  if (value.repairedTerms !== undefined) {
    const parsedRepaired = parseTokens(value.repairedTerms)
    if (!parsedRepaired) {
      return undefined
    }
    repairedTerms = parsedRepaired
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: VALID_ROUTES contains exactly RankedCursorRoute literals.
    route: value.route as RankedCursorRoute,
    plan: { literal, truncated, terms, body, phrase },
    ...(repairedTerms !== undefined ? { repairedTerms } : {})
  }
}

function parseRankedCursor(value: unknown): SessionSearchRankedCursor | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const { v, i, g, r, k, p, o, hits, retrieval, incomplete, queryTruncated } = value
  if (
    v !== 2 ||
    typeof i !== 'string' ||
    i.length < 1 ||
    i.length > 128 ||
    !isNonNegativeSafeInt(g) ||
    typeof r !== 'number' ||
    !Number.isSafeInteger(r) ||
    typeof k !== 'string' ||
    k.length > 128 ||
    (p !== undefined && (typeof p !== 'string' || p.length > 128)) ||
    !isNonNegativeSafeInt(o) ||
    !Array.isArray(hits) ||
    hits.length > SESSION_SEARCH_MAX_CANDIDATES ||
    typeof incomplete !== 'boolean' ||
    typeof queryTruncated !== 'boolean'
  ) {
    return null
  }
  const parsedHits: SessionSearchFrozenHit[] = []
  for (const hit of hits) {
    const parsedHit = parseHit(hit)
    if (!parsedHit) {
      return null
    }
    parsedHits.push(parsedHit)
  }
  const parsedRetrieval = parseRetrieval(retrieval)
  if (parsedRetrieval === undefined) {
    return null
  }
  return {
    v,
    i,
    g,
    r,
    k,
    ...(p !== undefined ? { p } : {}),
    o,
    hits: parsedHits,
    retrieval: parsedRetrieval,
    incomplete,
    queryTruncated
  }
}

export function encodeRankedSessionSearchCursor(cursor: SessionSearchRankedCursor): string {
  return `${PREFIX}${Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url')}`
}

export function createRankedSessionSearchCursor(args: {
  incarnation: string
  generation: number
  revision: number
  pageKey: string
  placementKey?: string
  offset: number
  hits: SessionSearchFrozenHit[]
  retrieval: SessionSearchRankedCursor['retrieval']
  incomplete: boolean
  queryTruncated: boolean
}): SessionSearchRankedCursor {
  return {
    v: 2,
    i: args.incarnation,
    g: args.generation,
    r: args.revision,
    k: args.pageKey,
    ...(args.placementKey !== undefined ? { p: args.placementKey } : {}),
    o: args.offset,
    hits: args.hits,
    retrieval: args.retrieval,
    incomplete: args.incomplete,
    queryTruncated: args.queryTruncated
  }
}

export function buildRankedRetrieval(
  retrieved: {
    plan: NonNullable<SessionSearchRankedCursor['retrieval']>['plan']
    route: NonNullable<SessionSearchRankedCursor['retrieval']>['route']
    repairedTerms?: string[]
  } | null
): SessionSearchRankedCursor['retrieval'] {
  return retrieved
    ? {
        plan: retrieved.plan,
        route: retrieved.route,
        ...(retrieved.repairedTerms ? { repairedTerms: retrieved.repairedTerms } : {})
      }
    : null
}

/** Legacy cursors retain raw-generation fencing and offset interpretation. */
export function decodeRankedSessionSearchCursor(
  raw: string,
  generation: number,
  revision: number,
  key: string,
  incarnation: string,
  placementKey?: string
): SessionSearchRankedCursor | null {
  if (!raw.startsWith(PREFIX)) {
    return null
  }
  let parsed: unknown
  try {
    if (raw.length > MAX_CURSOR_CHARS) {
      throw new Error('Cursor too large')
    }
    parsed = JSON.parse(Buffer.from(raw.slice(PREFIX.length), 'base64url').toString('utf8'))
  } catch {
    throw new SessionSearchCursorError('malformed', generation)
  }
  const cursor = parseRankedCursor(parsed)
  if (!cursor) {
    throw new SessionSearchCursorError('malformed', generation)
  }
  if (
    cursor.o >= cursor.hits.length ||
    new Set(cursor.hits.map((hit) => hit.s)).size !== cursor.hits.length
  ) {
    throw new SessionSearchCursorError('malformed', generation, cursor.g)
  }
  if (cursor.r !== revision || cursor.i !== incarnation || cursor.p !== placementKey) {
    throw new SessionSearchCursorError('stale-generation', generation, cursor.g)
  }
  if (cursor.k !== key) {
    throw new SessionSearchCursorError('different-query', generation, cursor.g)
  }
  return cursor
}
