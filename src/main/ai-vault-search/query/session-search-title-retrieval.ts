import type SyncDatabase from '../../sqlite/sync-database'
import {
  AI_VAULT_TITLE_FIT,
  aiVaultTitleFit,
  aiVaultTitleMatchesTerms,
  aiVaultTitleQuery,
  aiVaultTitleTermStartsWords,
  closerAiVaultTitleFit,
  type AiVaultTitleFit
} from '#shared/ai-vault/search/ai-vault-search-title-match'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  SESSION_SEARCH_QUERY_MAX_LENGTH,
  type SessionSearchRequest
} from './session-search-engine-types'
import type { SessionRow } from './session-search-hit-ranking'
import { SESSION_COLUMN_LIST, type RetrievalScope } from './session-search-retrieval'

// Title matches found without a message hit take at most this share of the candidates.
const TITLE_SHARE = 3
// Candidates each pass may read for each title match it keeps.
const TITLE_SCAN_FACTOR = 10
// How far back the newest-first pass looks; it reads sessions rather than the title index.
const RECENT_WINDOW_ROWS = 10_000
const NARROW_COLUMNS =
  'sessions.id, sessions.agent, sessions.session_id, sessions.title, sessions.cwd, sessions.file_path'
// The title index, newest row first; CROSS JOIN keeps it the outer loop so the walk stops early.
const TITLE_INDEX =
  'session_titles_fts CROSS JOIN sessions ON sessions.id = session_titles_fts.rowid'

type NarrowRow = Pick<SessionRow, 'id' | 'agent' | 'session_id' | 'title' | 'cwd' | 'file_path'>

type TitleMatches = {
  /** Sessions to list even without a message hit: every named one, then the newest by title. */
  sessions: SessionRow[]
  /** The lookup stopped at its share or its read budget, so more sessions may match by title. */
  incomplete: boolean
  /** How closely a session already in hand fits by title, however it was found; none when it does not match. */
  fit: (session: SessionRow) => AiVaultTitleFit
}

// Other letters that fold to the same one, besides its own uppercase.
const OTHER_CASE_FORMS: Record<string, string> = {
  i: '\u0130',
  k: '\u212a',
  å: '\u212b',
  θ: '\u03f4',
  σ: '\u03c2',
  ω: '\u2126',
  ǆ: '\u01c5',
  ǉ: '\u01c8',
  ǌ: '\u01cb',
  ǳ: '\u01f2'
}

/** A SQL test for titles holding the folded term. LIKE folds ASCII only, so a term with other cased letters spells every case in a GLOB. An all-ASCII term keeps the faster LIKE; the title index finds its rare forms such as the Kelvin sign. */
function titlePrefilter(term: string): { sql: string; value: string } {
  const chars = [...term]
  const likeFolds = (char: string): boolean =>
    !OTHER_CASE_FORMS[char] && (char < '\u0080' || char.toLowerCase() === char.toUpperCase())
  if (chars.every((char) => char < '\u0080') || chars.every(likeFolds)) {
    return { sql: `title LIKE ? ESCAPE '\\'`, value: `%${term.replace(/[\\%_]/g, '\\$&')}%` }
  }
  const glob = chars.map((char) => {
    // İ folds to i and this mark; the stored title may hold them as one letter.
    if (char === '\u0307') {
      return '*'
    }
    const upper = char.toUpperCase()
    if (upper === char) {
      return '*?['.includes(char) ? `[${char}]` : char
    }
    // A letter whose other case is several letters (ß) is left to the JS check.
    return [...upper].length === 1 ? `[${char}${upper}${OTHER_CASE_FORMS[char] ?? ''}]` : '?'
  })
  return { sql: 'title GLOB ?', value: `*${glob.join('')}*` }
}

/** The term as a quoted prefix phrase; a NUL would end the query string early. */
function titleIndexPhrase(term: string): string {
  return `"${term.replaceAll('"', '""').replaceAll('\0', ' ')}"*`
}

/** Sessions whose title has every query word at a word start, plus those the caller names, in the population message hits come from. */
export function sessionsMatchedByTitle(
  db: SyncDatabase,
  request: Pick<SessionSearchRequest, 'query' | 'namedSessions' | 'titles'>,
  scope: RetrievalScope,
  /** Message hits, already candidates: the title share is for sessions found no other way. */
  sessionsFound: readonly SessionRow[]
): TitleMatches {
  const named = request.namedSessions ?? []
  const namedKey = (agent: string, sessionId: string): string => `${agent}\0${sessionId}`
  // A name matched every word, so a caller that does not grade it leaves it at words anywhere.
  const namedFits = new Map<string, AiVaultTitleFit>()
  for (const { agent, sessionId, fit } of named) {
    const key = namedKey(agent, sessionId)
    const known = namedFits.get(key) ?? AI_VAULT_TITLE_FIT.words
    namedFits.set(key, closerAiVaultTitleFit(fit ?? AI_VAULT_TITLE_FIT.words, known))
  }
  const titleQuery = aiVaultTitleQuery(
    request.titles === false
      ? ''
      : sliceAtCodeUnitLimit(request.query, SESSION_SEARCH_QUERY_MAX_LENGTH)
  )
  const { terms } = titleQuery
  // SQL only narrows: the word-start rule and full Unicode case folding are decided here.
  const matches = (session: NarrowRow): boolean =>
    namedFits.has(namedKey(session.agent, session.session_id)) ||
    aiVaultTitleMatchesTerms(session.title, terms)
  const fit = (session: SessionRow): AiVaultTitleFit =>
    closerAiVaultTitleFit(
      aiVaultTitleFit(session.title, titleQuery),
      namedFits.get(namedKey(session.agent, session.session_id)) ?? AI_VAULT_TITLE_FIT.none
    )
  const { conditions, values } = scope.filter
  const limit = Math.ceil(scope.candidateLimit / TITLE_SHARE)
  const read = (
    select: { from: string; where: readonly string[]; order?: string },
    binds: readonly (string | number)[],
    max: number,
    accepts: (session: NarrowRow) => boolean = matches
  ): { ids: number[]; full: boolean; cut: boolean } => {
    const ids: number[] = []
    let seen = 0
    const rows = db
      .prepare(
        `SELECT ${NARROW_COLUMNS} FROM ${select.from} WHERE ${select.where.join(' AND ')}
         ${select.order ? `ORDER BY ${select.order}` : ''}`
      )
      .iterate(...binds)
    for (const row of rows) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The selected columns match the private sessions schema.
      const session = row as NarrowRow
      if (scope.matchesOperators(session) && accepts(session)) {
        ids.push(session.id)
      }
      seen += 1
      if (ids.length >= max || seen >= max * TITLE_SCAN_FACTOR) {
        return { ids, full: ids.length >= max, cut: true }
      }
    }
    return { ids, full: false, cut: false }
  }
  // Named sessions are asked for by identity, so they never compete for the title share.
  // Copies of one session share an id; the first row read stands for it.
  const taken = new Set<string>()
  const namedIds =
    named.length > 0
      ? read(
          {
            from: 'sessions INDEXED BY sessions_session_id',
            where: ['session_id IN (SELECT value FROM json_each(?))', ...conditions]
          },
          [JSON.stringify(named.map((session) => session.sessionId)), ...values],
          namedFits.size,
          (session) => {
            const key = namedKey(session.agent, session.session_id)
            if (!namedFits.has(key) || taken.has(key)) {
              return false
            }
            taken.add(key)
            return true
          }
        ).ids
      : []
  let titled: number[] = []
  let incomplete = false
  if (terms.length > 0) {
    const notFound = 'id NOT IN (SELECT value FROM json_each(?))'
    const found = JSON.stringify([...sessionsFound.map((session) => session.id), ...namedIds])
    // FTS drops these separators: "apiー"* would otherwise spend the entire read budget
    // on newer "apiary" rows. Check the marked words before the budget counts them.
    // Other punctuation can stand for a space in the matcher ("foo-apiー" matches "foo apiー").
    const markedWords = [...new Set(titleQuery.typed.filter((word) => /[ーｰ]/u.test(word)))].map(
      titlePrefilter
    )
    // Words that start spaced words are in the title index: newest row first, no table read.
    // The title tokenizer treats both prolonged sound marks as separators. A mark alone
    // has no FTS token, so keep the literal term for the bounded scan below.
    const indexed = terms.every((term) => aiVaultTitleTermStartsWords(term.replace(/[ーｰ]/gu, '')))
      ? read(
          {
            from: TITLE_INDEX,
            where: [
              'session_titles_fts MATCH ?',
              ...markedWords.map((part) => `sessions.${part.sql}`),
              ...conditions,
              notFound
            ],
            order: 'session_titles_fts.rowid DESC'
          },
          [
            terms.map(titleIndexPhrase).join(' AND '),
            ...markedWords.map((part) => part.value),
            ...values,
            found
          ],
          limit
        )
      : null
    titled = indexed?.ids ?? []
    if (!indexed || indexed.cut) {
      // The index pass stopped early, or the words are in a script it cannot split: walk the
      // newest sessions by recency, a bounded read, and let the index pass fill the rest.
      const prefilters = terms.map(titlePrefilter)
      const edge = db
        .prepare('SELECT updated_at FROM sessions ORDER BY updated_at DESC LIMIT 1 OFFSET ?')
        .get(RECENT_WINDOW_ROWS)
      // Rows without a timestamp sort last: when the edge is one of them, the window is the dated rows.
      const window = !edge
        ? null
        : typeof edge.updated_at === 'string'
          ? { sql: 'updated_at >= ?', values: [edge.updated_at] }
          : { sql: 'updated_at IS NOT NULL', values: [] }
      const newest = read(
        {
          from: 'sessions INDEXED BY sessions_updated_at',
          where: [
            ...(window ? [window.sql] : []),
            ...prefilters.map((prefilter) => prefilter.sql),
            ...conditions,
            notFound
          ],
          order: 'updated_at DESC, id DESC'
        },
        [
          ...(window?.values ?? []),
          ...prefilters.map((prefilter) => prefilter.value),
          ...values,
          found
        ],
        limit
      )
      titled = [...new Set([...newest.ids, ...titled])].slice(0, limit)
      // Without the index pass this walk is the whole answer: report its stop, and that it
      // never looked past the window.
      incomplete = indexed ? indexed.cut : newest.cut || window !== null
    }
  }
  const ids = [...new Set([...namedIds, ...titled])]
  if (ids.length === 0) {
    return { sessions: [], incomplete, fit }
  }
  const sessions = db
    .prepare(
      `SELECT ${SESSION_COLUMN_LIST} FROM sessions WHERE id IN (SELECT value FROM json_each(?))`
    )
    .all(JSON.stringify(ids))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The selected columns match the private sessions schema defining SessionRow.
  return { sessions: sessions as SessionRow[], incomplete, fit }
}
