export const SETTINGS_SEARCH_ALL_WORDS_MAX_TOKENS = 8
export const SETTINGS_SEARCH_TYPO_MIN_LENGTH = 4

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

export type SettingsSearchTypoScript = 'latin' | 'cyrillic' | null

export type SettingsSearchQueryToken = {
  text: string
  unsegmented: boolean
  typoScript: SettingsSearchTypoScript
}

export type TitleWordsMatch = {
  inOrder: boolean
  allExact: boolean
  usedTypo: boolean
}

export function getSettingsSearchTypoScript(word: string): SettingsSearchTypoScript {
  if (word.length < SETTINGS_SEARCH_TYPO_MIN_LENGTH) {
    return null
  }
  let hasLatin = false
  let hasCyrillic = false
  for (let i = 0; i < word.length; i += 1) {
    const code = word.charCodeAt(i)
    if (code >= 0x30 && code <= 0x39) {
      continue
    }
    if (code >= 0x61 && code <= 0x7a) {
      hasLatin = true
      continue
    }
    if ((code >= 0x0430 && code <= 0x044f) || code === 0x0451) {
      hasCyrillic = true
      continue
    }
    return null
  }
  if (hasLatin && !hasCyrillic) {
    return 'latin'
  }
  if (hasCyrillic && !hasLatin) {
    return 'cyrillic'
  }
  return null
}

/** Damerau-Levenshtein distance <= 1 (sub, insert, delete, or adjacent swap) within one script. */
export function isWithinOneSettingsSearchEdit(
  a: string,
  b: string,
  aScript: SettingsSearchTypoScript = getSettingsSearchTypoScript(a)
): boolean {
  if (aScript === null || Math.abs(a.length - b.length) > 1) {
    return false
  }
  if (getSettingsSearchTypoScript(b) !== aScript) {
    return false
  }
  const shared = Math.min(a.length, b.length)
  let i = 0
  while (i < shared && a.charCodeAt(i) === b.charCodeAt(i)) {
    i += 1
  }
  if (i === shared) {
    return true
  }
  if (a.length === b.length) {
    if (a.slice(i + 1) === b.slice(i + 1)) {
      return true
    }
    return (
      i + 1 < a.length &&
      a.charCodeAt(i) === b.charCodeAt(i + 1) &&
      a.charCodeAt(i + 1) === b.charCodeAt(i) &&
      a.slice(i + 2) === b.slice(i + 2)
    )
  }
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1)
}

export type SettingsSearchWordSpan = { text: string; start: number; end: number }

export function splitSettingsSearchWordSpans(folded: string): SettingsSearchWordSpan[] {
  const spans: SettingsSearchWordSpan[] = []
  for (const runMatch of folded.matchAll(SETTINGS_SEARCH_WORD_RE)) {
    const run = runMatch[0]
    const runStart = runMatch.index
    if (UNSEGMENTED_SCRIPT_CHAR_RE.test(run)) {
      // Split only where unspaced scripts meet others: ai额度 -> ai | 额度.
      for (const subMatch of run.matchAll(UNSEGMENTED_SCRIPT_RUN_RE)) {
        const start = runStart + subMatch.index
        spans.push({ text: subMatch[0], start, end: start + subMatch[0].length })
      }
    } else {
      spans.push({ text: run, start: runStart, end: runStart + run.length })
    }
  }
  return spans
}

export function splitSettingsSearchWords(folded: string): string[] {
  return splitSettingsSearchWordSpans(folded).map((span) => span.text)
}

export function tokenizeSettingsSearchQuery(
  normalizedQuery: string
): SettingsSearchQueryToken[] | null {
  const words = splitSettingsSearchWords(normalizedQuery)
  if (words.length === 0) {
    return null
  }
  const distinct = [...new Set(words)]
  if (distinct.length > SETTINGS_SEARCH_ALL_WORDS_MAX_TOKENS) {
    return null
  }
  return distinct.map((text) => ({
    text,
    unsegmented: UNSEGMENTED_SCRIPT_CHAR_RE.test(text),
    typoScript: getSettingsSearchTypoScript(text)
  }))
}

/** Matches queries like "aiprovider" against joined word boundaries in "AI Provider Accounts". */
export function matchesCompactTitle(
  normalizedQuery: string,
  titleWords: readonly string[]
): boolean {
  if (normalizedQuery.length < SETTINGS_SEARCH_TYPO_MIN_LENGTH || titleWords.length < 2) {
    return false
  }
  for (let start = 0; start < titleWords.length - 1; start += 1) {
    let joined = titleWords[start]
    if (!normalizedQuery.startsWith(joined) && !joined.startsWith(normalizedQuery)) {
      continue
    }
    for (let end = start + 1; end < titleWords.length; end += 1) {
      joined += titleWords[end]
      if (joined.startsWith(normalizedQuery)) {
        return true
      }
      if (joined.length >= normalizedQuery.length) {
        break
      }
    }
  }
  return false
}

type WordMatchKind = 'exact' | 'prefix' | 'typo' | null

function classifyWordMatch(
  token: SettingsSearchQueryToken,
  word: string,
  allowTypos: boolean
): WordMatchKind {
  if (word === token.text) {
    return 'exact'
  }
  if (word.startsWith(token.text)) {
    return 'prefix'
  }
  if (allowTypos && isWithinOneSettingsSearchEdit(token.text, word, token.typoScript)) {
    return 'typo'
  }
  return null
}

function findBestTitleWordMatch(
  token: SettingsSearchQueryToken,
  titleWords: readonly string[],
  startIndex: number,
  used: ReadonlySet<number> | null,
  allowTypos: boolean
): { index: number; kind: Exclude<WordMatchKind, null> } | null {
  let bestIndex = -1
  let bestKind: WordMatchKind = null
  for (let i = startIndex; i < titleWords.length; i += 1) {
    if (used?.has(i)) {
      continue
    }
    const kind = classifyWordMatch(token, titleWords[i], allowTypos)
    if (kind === 'exact') {
      return { index: i, kind }
    }
    if (kind === 'prefix' && bestKind !== 'prefix') {
      bestIndex = i
      bestKind = kind
    } else if (kind === 'typo' && bestKind === null) {
      bestIndex = i
      bestKind = kind
    }
  }
  return bestKind === null ? null : { index: bestIndex, kind: bestKind }
}

function matchTitleWordsInOrder(
  tokens: readonly SettingsSearchQueryToken[],
  title: string,
  titleWords: readonly string[],
  allowTypos: boolean
): TitleWordsMatch | null {
  let cursor = 0
  let allExact = true
  let usedTypo = false
  for (const token of tokens) {
    if (token.unsegmented) {
      if (!title.includes(token.text)) {
        return null
      }
      continue
    }
    const match = findBestTitleWordMatch(token, titleWords, cursor, null, allowTypos)
    if (!match) {
      return null
    }
    allExact &&= match.kind === 'exact'
    usedTypo ||= match.kind === 'typo'
    cursor = match.index + 1
  }
  return { inOrder: true, allExact, usedTypo }
}

function matchTitleWordsUnordered(
  tokens: readonly SettingsSearchQueryToken[],
  title: string,
  titleWords: readonly string[],
  allowTypos: boolean
): TitleWordsMatch | null {
  // Match longer tokens first so "ai" claims "ai" before "a" does.
  const ordered = [...tokens].sort((a, b) => b.text.length - a.text.length)
  const used = new Set<number>()
  let allExact = true
  let usedTypo = false
  for (const token of ordered) {
    if (token.unsegmented) {
      if (!title.includes(token.text)) {
        return null
      }
      continue
    }
    const match = findBestTitleWordMatch(token, titleWords, 0, used, allowTypos)
    if (!match) {
      return null
    }
    used.add(match.index)
    allExact &&= match.kind === 'exact'
    usedTypo ||= match.kind === 'typo'
  }
  return { inOrder: false, allExact, usedTypo }
}

export function matchTitleWords(
  tokens: readonly SettingsSearchQueryToken[],
  title: string,
  titleWords: readonly string[],
  allowTypos: boolean
): TitleWordsMatch | null {
  return (
    matchTitleWordsInOrder(tokens, title, titleWords, allowTypos) ??
    matchTitleWordsUnordered(tokens, title, titleWords, allowTypos)
  )
}

export function matchesCrossFieldWords(
  tokens: readonly SettingsSearchQueryToken[],
  fields: readonly string[],
  fieldWords: ReadonlySet<string>,
  allowTypos: boolean
): boolean {
  const ordered = [...tokens].sort((a, b) => b.text.length - a.text.length)
  const used = new Set<string>()
  for (const token of ordered) {
    if (token.unsegmented) {
      if (!fields.some((field) => field.includes(token.text))) {
        return false
      }
      continue
    }
    if (fieldWords.has(token.text) && !used.has(token.text)) {
      used.add(token.text)
      continue
    }
    let matched: string | null = null
    let matchedViaTypo = false
    for (const word of fieldWords) {
      if (used.has(word)) {
        continue
      }
      if (word.startsWith(token.text)) {
        matched = word
        matchedViaTypo = false
        break
      }
      if (
        allowTypos &&
        matched === null &&
        isWithinOneSettingsSearchEdit(token.text, word, token.typoScript)
      ) {
        matched = word
        matchedViaTypo = true
      }
    }
    if (matched === null || (!allowTypos && matchedViaTypo)) {
      return false
    }
    used.add(matched)
  }
  return true
}
