import type { ProjectSettingsSubpage } from '../repository/project/ProjectSettingsHub'
import { isClipboardTextByteLengthOverLimit } from '#shared/clipboard/clipboard-text'
import {
  matchesCompactTitle,
  matchesCrossFieldWords,
  matchTitleWords,
  splitSettingsSearchWords,
  tokenizeSettingsSearchQuery,
  type SettingsSearchQueryToken,
  type TitleWordsMatch
} from './settings-search-fuzzy'
import {
  createSettingsSearchQueryCandidates,
  type SettingsSearchSynonymQueryCandidate
} from './settings-search-synonyms'

export type SettingsSearchEntry = {
  projectSubPage?: ProjectSettingsSubpage
  title: string
  description?: string
  keywords?: string[]
  cmdJKeywords?: string[]
  targetSectionId?: string
  /** Scroll target for settings search only; unlike targetSectionId it adds no Cmd-J row. */
  settingsSearchTargetId?: string
}

export const SETTINGS_SEARCH_QUERY_MAX_BYTES = 2 * 1024
const SETTINGS_SEARCH_NO_MATCH_SCORE = 0
const SETTINGS_SEARCH_EMPTY_QUERY_SCORE = 1
// Below every whole-query tier: word matches spread across one entry's fields only fill gaps.
const SETTINGS_SEARCH_ALL_WORDS_SCORE = 100
const SETTINGS_SEARCH_PANE_TITLE_TYPO_SCORE = 80
const SETTINGS_SEARCH_ENTRY_TITLE_TYPO_SCORE = 60
const SETTINGS_SEARCH_CROSS_FIELD_TYPO_SCORE = 40

const EMPTY_STRINGS: readonly string[] = []
const NON_ASCII_RE = /[\u0080-\u{10ffff}]/u
const COMBINING_DIACRITIC_RE = /[\u0300-\u036f]+/g

type SettingsSearchScoreTier = {
  exact: number
  prefix: number
  substring: number
}

type SettingsSearchRankCandidate<T> = {
  item: T
  index: number
  score: number
}

type RankedSettingsSearchItem<T> = {
  item: T
  score: number
}

type SettingsSearchQueryState = {
  normalized: string
  /** Null when the query has no word tokens or exceeds the distinct-word cap. */
  tokens: readonly SettingsSearchQueryToken[] | null
  hasMultiWordTokens: boolean
  hasTypoCandidate: boolean
}

type CachedSettingsSearchEntry = {
  rawTitle: string
  rawDescription: string | undefined
  rawKeywords: readonly string[]
  title: string | undefined
  description: string | undefined
  keywords: readonly string[]
  fields: readonly string[]
  titleWords: readonly string[] | undefined
  words: ReadonlySet<string> | undefined
}

const settingsSearchEntryCache = new WeakMap<SettingsSearchEntry, CachedSettingsSearchEntry>()

const PANE_TITLE_SCORE: SettingsSearchScoreTier = {
  exact: 900,
  prefix: 850,
  substring: 800
}

const ENTRY_TITLE_SCORE: SettingsSearchScoreTier = {
  exact: 700,
  prefix: 650,
  substring: 600
}

const DESCRIPTION_SCORE: SettingsSearchScoreTier = {
  exact: 500,
  prefix: 450,
  substring: 400
}

const KEYWORD_SCORE: SettingsSearchScoreTier = {
  exact: 300,
  prefix: 250,
  substring: 200
}

export function isSettingsSearchQueryTooLarge(
  query: string,
  maxBytes = SETTINGS_SEARCH_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

// Strip combining diacritics and fold Turkish ı -> i so plain-ASCII queries match accented copy.
export function foldSettingsSearchText(value: string): string {
  if (!NON_ASCII_RE.test(value)) {
    return value.toLowerCase()
  }
  const folded = value.normalize('NFD').replace(COMBINING_DIACRITIC_RE, '').toLowerCase()
  const normalized = folded.replaceAll('ı', 'i')
  return NON_ASCII_RE.test(normalized) ? normalized.normalize('NFC') : normalized
}

export function normalizeSettingsSearchQuery(query: string): string {
  return foldSettingsSearchText(query.trim())
}

function createSettingsSearchQueryState(normalizedQuery: string): SettingsSearchQueryState {
  const tokens = tokenizeSettingsSearchQuery(normalizedQuery)
  return {
    normalized: normalizedQuery,
    tokens,
    hasMultiWordTokens:
      tokens !== null && (tokens.length >= 2 || normalizedQuery !== tokens[0].text),
    hasTypoCandidate: tokens !== null && tokens.some((token) => token.typoScript !== null)
  }
}

function scoreFoldedSettingsSearchText(
  normalizedQuery: string,
  foldedValue: string | undefined,
  tier: SettingsSearchScoreTier
): number {
  if (!foldedValue) {
    return SETTINGS_SEARCH_NO_MATCH_SCORE
  }
  if (foldedValue === normalizedQuery) {
    return tier.exact
  }
  if (foldedValue.startsWith(normalizedQuery)) {
    return tier.prefix
  }
  if (foldedValue.includes(normalizedQuery)) {
    return tier.substring
  }
  return SETTINGS_SEARCH_NO_MATCH_SCORE
}

function getCachedSettingsSearchEntry(entry: SettingsSearchEntry): CachedSettingsSearchEntry {
  const rawKeywords = entry.keywords ?? EMPTY_STRINGS
  const cached = settingsSearchEntryCache.get(entry)
  if (
    cached &&
    cached.rawTitle === entry.title &&
    cached.rawDescription === entry.description &&
    cached.rawKeywords.length === rawKeywords.length &&
    cached.rawKeywords.every((value, index) => value === rawKeywords[index])
  ) {
    return cached
  }
  const title = entry.title ? foldSettingsSearchText(entry.title) : undefined
  const description = entry.description ? foldSettingsSearchText(entry.description) : undefined
  const keywords = rawKeywords.length > 0 ? rawKeywords.map(foldSettingsSearchText) : EMPTY_STRINGS
  const next: CachedSettingsSearchEntry = {
    rawTitle: entry.title,
    rawDescription: entry.description,
    rawKeywords: rawKeywords.length > 0 ? [...rawKeywords] : EMPTY_STRINGS,
    title,
    description,
    keywords,
    fields: [title, description, ...keywords].filter((field): field is string => Boolean(field)),
    titleWords: undefined,
    words: undefined
  }
  settingsSearchEntryCache.set(entry, next)
  return next
}

function getCachedTitleWords(cached: CachedSettingsSearchEntry): readonly string[] {
  return cached.title
    ? (cached.titleWords ??= splitSettingsSearchWords(cached.title))
    : EMPTY_STRINGS
}

function getCachedFieldWords(cached: CachedSettingsSearchEntry): ReadonlySet<string> {
  return (cached.words ??= new Set(cached.fields.flatMap(splitSettingsSearchWords)))
}

function scoreTitleWordsResult(match: TitleWordsMatch, titleTier: SettingsSearchScoreTier): number {
  return match.inOrder ? titleTier.substring - (match.allExact ? 20 : 30) : titleTier.substring - 40
}

function scoreSettingsSearchEntry(
  query: SettingsSearchQueryState,
  entry: SettingsSearchEntry,
  titleTier: SettingsSearchScoreTier
): number {
  const cached = getCachedSettingsSearchEntry(entry)
  const titleScore = scoreFoldedSettingsSearchText(query.normalized, cached.title, titleTier)
  if (titleScore > SETTINGS_SEARCH_NO_MATCH_SCORE) {
    return titleScore
  }

  let wholeQueryScore = scoreFoldedSettingsSearchText(
    query.normalized,
    cached.description,
    DESCRIPTION_SCORE
  )
  for (const keyword of cached.keywords) {
    wholeQueryScore = Math.max(
      wholeQueryScore,
      scoreFoldedSettingsSearchText(query.normalized, keyword, KEYWORD_SCORE)
    )
  }

  // Title word-prefix / compact matches outrank description/keyword hits (e.g. "ai accounts" -> "AI Provider Accounts").
  if (cached.title && query.tokens) {
    const titleWords = getCachedTitleWords(cached)
    const titleMatch = query.hasMultiWordTokens
      ? matchTitleWords(query.tokens, cached.title, titleWords, false)
      : null
    if (titleMatch) {
      return Math.max(wholeQueryScore, scoreTitleWordsResult(titleMatch, titleTier))
    }
    if (!query.hasMultiWordTokens && matchesCompactTitle(query.normalized, titleWords)) {
      return Math.max(wholeQueryScore, titleTier.substring - 50)
    }
  }

  if (wholeQueryScore > SETTINGS_SEARCH_NO_MATCH_SCORE) {
    return wholeQueryScore
  }
  if (!query.tokens) {
    return SETTINGS_SEARCH_NO_MATCH_SCORE
  }
  if (
    query.hasMultiWordTokens &&
    matchesCrossFieldWords(query.tokens, cached.fields, getCachedFieldWords(cached), false)
  ) {
    return SETTINGS_SEARCH_ALL_WORDS_SCORE
  }
  if (!query.hasTypoCandidate) {
    return SETTINGS_SEARCH_NO_MATCH_SCORE
  }
  if (
    cached.title &&
    matchTitleWords(query.tokens, cached.title, getCachedTitleWords(cached), true)
  ) {
    return titleTier === PANE_TITLE_SCORE
      ? SETTINGS_SEARCH_PANE_TITLE_TYPO_SCORE
      : SETTINGS_SEARCH_ENTRY_TITLE_TYPO_SCORE
  }
  return matchesCrossFieldWords(query.tokens, cached.fields, getCachedFieldWords(cached), true)
    ? SETTINGS_SEARCH_CROSS_FIELD_TYPO_SCORE
    : SETTINGS_SEARCH_NO_MATCH_SCORE
}

type SettingsSearchScoreOptions = {
  /** Rank the first entry as the pane title; off for a single setting's entry. */
  firstEntryIsPane?: boolean
}

function scoreSettingsSearchWithQuery(
  query: SettingsSearchQueryState,
  entries: SettingsSearchEntry | readonly SettingsSearchEntry[],
  { firstEntryIsPane = true }: SettingsSearchScoreOptions = {}
): number {
  const values: readonly SettingsSearchEntry[] = Array.isArray(entries) ? entries : [entries]
  return values.reduce((score, entry, index) => {
    // The first entry is the pane title; rank it above setting titles.
    const titleScore = index === 0 && firstEntryIsPane ? PANE_TITLE_SCORE : ENTRY_TITLE_SCORE
    return Math.max(score, scoreSettingsSearchEntry(query, entry, titleScore))
  }, SETTINGS_SEARCH_NO_MATCH_SCORE)
}

/** Ranks literal query text above its known synonyms so direct matches stay more relevant. */
function scoreSettingsSearchWithQueryCandidates(
  candidates: readonly SettingsSearchSynonymQueryCandidate<SettingsSearchQueryState>[],
  entries: SettingsSearchEntry | readonly SettingsSearchEntry[],
  options: SettingsSearchScoreOptions = {}
): number {
  return candidates.reduce(
    (score, candidate) =>
      Math.max(
        score,
        Math.floor(
          scoreSettingsSearchWithQuery(candidate.state, entries, options) * candidate.scoreScale
        )
      ),
    SETTINGS_SEARCH_NO_MATCH_SCORE
  )
}

export function scoreSettingsSearch(
  query: string,
  entries: SettingsSearchEntry | readonly SettingsSearchEntry[],
  options: SettingsSearchScoreOptions = {}
): number {
  if (isSettingsSearchQueryTooLarge(query)) {
    return SETTINGS_SEARCH_NO_MATCH_SCORE
  }
  const normalizedQuery = normalizeSettingsSearchQuery(query)
  if (!normalizedQuery) {
    return SETTINGS_SEARCH_EMPTY_QUERY_SCORE
  }
  return scoreSettingsSearchWithQueryCandidates(
    createSettingsSearchQueryCandidates(normalizedQuery, createSettingsSearchQueryState),
    entries,
    options
  )
}

export function getSettingsSectionSearchEntries(section: {
  title: string
  description: string
  searchKeywords?: string[]
  searchEntries: readonly SettingsSearchEntry[]
}): SettingsSearchEntry[] {
  // Ranking and filtering need the same pane entry so title-only hits render content.
  return [
    { title: section.title, description: section.description, keywords: section.searchKeywords },
    ...section.searchEntries
  ]
}

export function rankSettingsSearchItems<T>(
  query: string,
  items: readonly T[],
  getEntries: (item: T) => SettingsSearchEntry | readonly SettingsSearchEntry[],
  getScoreOptions?: (item: T) => SettingsSearchScoreOptions
): RankedSettingsSearchItem<T>[] {
  if (isSettingsSearchQueryTooLarge(query)) {
    return []
  }
  const normalizedQuery = normalizeSettingsSearchQuery(query)
  if (!normalizedQuery) {
    return items.map((item) => ({ item, score: SETTINGS_SEARCH_EMPTY_QUERY_SCORE }))
  }

  // Tokenize each whole-query candidate once per ranking; scoring runs for every item on each keystroke.
  const queryCandidates = createSettingsSearchQueryCandidates(
    normalizedQuery,
    createSettingsSearchQueryState
  )
  return items
    .map((item, index): SettingsSearchRankCandidate<T> => ({
      item,
      index,
      score: scoreSettingsSearchWithQueryCandidates(
        queryCandidates,
        getEntries(item),
        getScoreOptions?.(item)
      )
    }))
    .filter((candidate) => candidate.score > SETTINGS_SEARCH_NO_MATCH_SCORE)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ item, score }) => ({ item, score }))
}

export function matchesSettingsSearch(
  query: string,
  entries: SettingsSearchEntry | readonly SettingsSearchEntry[]
): boolean {
  return scoreSettingsSearch(query, entries) > SETTINGS_SEARCH_NO_MATCH_SCORE
}
