import { isClipboardTextByteLengthOverLimit } from '../../../../../shared/clipboard/clipboard-text'
import {
  createSettingsSearchQueryCandidates,
  type SettingsSearchSynonymQueryCandidate
} from './settings-search-synonyms'

export type SettingsSearchEntry = {
  title: string
  description?: string
  keywords?: string[]
  cmdJKeywords?: string[]
  targetSectionId?: string
}

export const SETTINGS_SEARCH_QUERY_MAX_BYTES = 2 * 1024
const SETTINGS_SEARCH_NO_MATCH_SCORE = 0
const SETTINGS_SEARCH_EMPTY_QUERY_SCORE = 1
// Below every whole-query tier: word matches spread across one entry's fields only fill gaps.
const SETTINGS_SEARCH_ALL_WORDS_SCORE = 100
const SETTINGS_SEARCH_ALL_WORDS_MAX_TOKENS = 8
// Shorter Latin tokens must equal a word so "on us" cannot hit "optional"/"status".
const SETTINGS_SEARCH_PREFIX_MIN_LENGTH = 3

const EMPTY_STRINGS: readonly string[] = []
const NON_ASCII_RE = /[\u0080-\u{10ffff}]/u
const COMBINING_DIACRITIC_RE = /[\u0300-\u036f]+/g
const SETTINGS_SEARCH_WORD_RE = /[\p{L}\p{M}\p{N}]+/gu
// Han/Kana/Hangul have no word spaces; scx keeps the shared Kana long-vowel mark (ー) in its word.
const UNSEGMENTED_SCRIPTS =
  '\\p{Script_Extensions=Han}\\p{Script_Extensions=Hiragana}\\p{Script_Extensions=Katakana}\\p{Script_Extensions=Hangul}'
const UNSEGMENTED_SCRIPT_BASE = `(?!\\p{M})[${UNSEGMENTED_SCRIPTS}]`
const UNSEGMENTED_SCRIPT_CHAR_RE = new RegExp(UNSEGMENTED_SCRIPT_BASE, 'u')
// Each starter excludes marks, so a mark stays with the preceding base across script boundaries.
const UNSEGMENTED_SCRIPT_RUN_RE = new RegExp(
  `(?:${UNSEGMENTED_SCRIPT_BASE}\\p{M}*)+|(?:[^${UNSEGMENTED_SCRIPTS}\\p{M}]\\p{M}*)+|\\p{M}+`,
  'gu'
)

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

export type RankedSettingsSearchItem<T> = {
  item: T
  score: number
}

type SettingsSearchQueryToken = {
  text: string
  unsegmented: boolean
}

type SettingsSearchQueryState = {
  normalized: string
  /** Null when the query is a single word or has too many distinct words for the fallback. */
  allWordsTokens: readonly SettingsSearchQueryToken[] | null
}

type CachedSettingsSearchEntry = {
  rawTitle: string
  rawDescription: string | undefined
  rawKeywords: readonly string[]
  title: string | undefined
  description: string | undefined
  keywords: readonly string[]
  fields: readonly string[]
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

function splitSettingsSearchWords(folded: string): string[] {
  const words: string[] = []
  for (const run of folded.match(SETTINGS_SEARCH_WORD_RE) ?? []) {
    if (UNSEGMENTED_SCRIPT_CHAR_RE.test(run)) {
      // Split only where unspaced scripts meet others: ai额度 -> ai | 额度.
      words.push(...(run.match(UNSEGMENTED_SCRIPT_RUN_RE) ?? []))
    } else {
      words.push(run)
    }
  }
  return words
}

function getAllWordsTokens(normalizedQuery: string): SettingsSearchQueryToken[] | null {
  const words = splitSettingsSearchWords(normalizedQuery)
  if (words.length < 2) {
    return null
  }
  const distinct = [...new Set(words)]
  if (distinct.length > SETTINGS_SEARCH_ALL_WORDS_MAX_TOKENS) {
    return null
  }
  return distinct.map((text) => ({ text, unsegmented: UNSEGMENTED_SCRIPT_CHAR_RE.test(text) }))
}

function createSettingsSearchQueryState(normalizedQuery: string): SettingsSearchQueryState {
  return { normalized: normalizedQuery, allWordsTokens: getAllWordsTokens(normalizedQuery) }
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
    words: undefined
  }
  settingsSearchEntryCache.set(entry, next)
  return next
}

function matchesAllSettingsSearchWords(
  tokens: readonly SettingsSearchQueryToken[],
  cached: CachedSettingsSearchEntry
): boolean {
  for (const token of tokens) {
    if (token.unsegmented) {
      if (!cached.fields.some((field) => field.includes(token.text))) {
        return false
      }
      continue
    }
    cached.words ??= new Set(cached.fields.flatMap(splitSettingsSearchWords))
    const fieldWords = cached.words
    if (token.text.length < SETTINGS_SEARCH_PREFIX_MIN_LENGTH) {
      if (!fieldWords.has(token.text)) {
        return false
      }
      continue
    }
    let found = false
    for (const word of fieldWords) {
      if (word.startsWith(token.text)) {
        found = true
        break
      }
    }
    if (!found) {
      return false
    }
  }
  return true
}

function scoreSettingsSearchEntry(
  query: SettingsSearchQueryState,
  entry: SettingsSearchEntry,
  titleTier: SettingsSearchScoreTier
): number {
  const cached = getCachedSettingsSearchEntry(entry)
  let wholeQueryScore = Math.max(
    scoreFoldedSettingsSearchText(query.normalized, cached.title, titleTier),
    scoreFoldedSettingsSearchText(query.normalized, cached.description, DESCRIPTION_SCORE)
  )
  for (const keyword of cached.keywords) {
    wholeQueryScore = Math.max(
      wholeQueryScore,
      scoreFoldedSettingsSearchText(query.normalized, keyword, KEYWORD_SCORE)
    )
  }
  if (wholeQueryScore > SETTINGS_SEARCH_NO_MATCH_SCORE || !query.allWordsTokens) {
    return wholeQueryScore
  }
  return matchesAllSettingsSearchWords(query.allWordsTokens, cached)
    ? SETTINGS_SEARCH_ALL_WORDS_SCORE
    : SETTINGS_SEARCH_NO_MATCH_SCORE
}

export type SettingsSearchScoreOptions = {
  /** Rank the first entry as the pane title; off for a single setting's entry. */
  firstEntryIsPane?: boolean
}

function scoreSettingsSearchWithQuery(
  query: SettingsSearchQueryState,
  entries: SettingsSearchEntry | SettingsSearchEntry[],
  { firstEntryIsPane = true }: SettingsSearchScoreOptions = {}
): number {
  const values = Array.isArray(entries) ? entries : [entries]
  return values.reduce((score, entry, index) => {
    // The first entry is the pane title; rank it above setting titles.
    const titleScore = index === 0 && firstEntryIsPane ? PANE_TITLE_SCORE : ENTRY_TITLE_SCORE
    return Math.max(score, scoreSettingsSearchEntry(query, entry, titleScore))
  }, SETTINGS_SEARCH_NO_MATCH_SCORE)
}

/** Ranks literal query text above its known synonyms so direct matches stay more relevant. */
function scoreSettingsSearchWithQueryCandidates(
  candidates: readonly SettingsSearchSynonymQueryCandidate<SettingsSearchQueryState>[],
  entries: SettingsSearchEntry | SettingsSearchEntry[],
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
  entries: SettingsSearchEntry | SettingsSearchEntry[],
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
  searchEntries: readonly SettingsSearchEntry[]
}): SettingsSearchEntry[] {
  // Ranking and filtering need the same pane entry so title-only hits render content.
  return [{ title: section.title, description: section.description }, ...section.searchEntries]
}

export function rankSettingsSearchItems<T>(
  query: string,
  items: readonly T[],
  getEntries: (item: T) => SettingsSearchEntry | SettingsSearchEntry[],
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
  entries: SettingsSearchEntry | SettingsSearchEntry[]
): boolean {
  return scoreSettingsSearch(query, entries) > SETTINGS_SEARCH_NO_MATCH_SCORE
}
