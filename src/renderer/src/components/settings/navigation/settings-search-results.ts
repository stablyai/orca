import type { MatchRange } from '#shared/palette-match/normalized-text'
import type { SettingsNavSection } from './settings-navigation-types'
import {
  foldSettingsSearchText,
  getSettingsSectionSearchEntries,
  isSettingsSearchQueryTooLarge,
  normalizeSettingsSearchQuery,
  rankSettingsSearchItems,
  type SettingsSearchEntry
} from '../search/settings-search'
import {
  isWithinOneSettingsSearchEdit,
  splitSettingsSearchWordSpans,
  tokenizeSettingsSearchQuery
} from '../search/settings-search-fuzzy'
import { getSettingsTitleTargetId } from '../section-layout/settings-target-highlight'

const NON_ASCII_RE = /[\u0080-\u{10ffff}]/u
// Hangul vowel/final jamo are \p{L}, not \p{M}, yet NFC composes them into the preceding syllable.
const COMBINING_OR_HANGUL_TRAILING_RE = /[\p{M}\u1160-\u11ff\ud7b0-\ud7ff]/u

function codePointLengthAt(text: string, index: number): number {
  const code = text.charCodeAt(index)
  if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
    const low = text.charCodeAt(index + 1)
    if (low >= 0xdc00 && low <= 0xdfff) {
      return 2
    }
  }
  return 1
}

function isFastNonTrailingCode(code: number): boolean {
  return (
    code < 0x0300 ||
    (code >= 0x0400 && code <= 0x0482) ||
    (code >= 0x3041 && code <= 0x3096) ||
    (code >= 0x30a1 && code <= 0x30fc) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7a3)
  )
}

// Fast-path single BMP chars whose foldSettingsSearchText result needs no NFD/NFC roundtrip.
function fastFoldSingleBmpChar(code: number, char: string): string | null {
  if (code < 0x80) {
    return code >= 0x41 && code <= 0x5a ? String.fromCharCode(code + 32) : char
  }
  if (code >= 0x0430 && code <= 0x044f && code !== 0x0439) {
    return char
  }
  if (code >= 0x0410 && code <= 0x042f && code !== 0x0419) {
    return String.fromCharCode(code + 32)
  }
  if (
    (code >= 0x3041 && code <= 0x3096) ||
    (code >= 0x30a1 && code <= 0x30fa) ||
    code === 0x30fc ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7a3)
  ) {
    return char
  }
  return null
}

// Enough to scan; past this the query is too broad to be useful.
export const SETTINGS_SEARCH_RESULT_LIMIT = 50

export type SettingsSearchResult = {
  key: string
  section: SettingsNavSection
  entry: SettingsSearchEntry
  isPane: boolean
  /** Scroll target inside the pane; the pane id itself means "show from the top". */
  targetId: string
  /** Also carries the terms of other entries with the same title on its page. */
  hasMergedTerms?: true
}

export function buildSettingsSearchResults(
  sections: readonly SettingsNavSection[],
  resolveAnchorId: (section: SettingsNavSection, entry: SettingsSearchEntry) => string | undefined
): SettingsSearchResult[] {
  const results: SettingsSearchResult[] = []
  // Kept after every row so that merged terms lose a score tie against any row's own terms.
  const mergedResults: SettingsSearchResult[] = []
  for (const section of sections) {
    const resultByTitle = new Map<string, SettingsSearchResult>()
    const mergedByTitle = new Map<string, SettingsSearchResult>()
    getSettingsSectionSearchEntries(section).forEach((entry, index) => {
      const ownTargetId = entry.settingsSearchTargetId ?? entry.targetSectionId
      const shown = resultByTitle.get(entry.title)
      if (shown) {
        // Same title, own destination (terminal vs app "Dark theme"): ranking keeps the better one.
        // Without its description, which would outscore the first row on "dark mode".
        if (!shown.isPane && ownTargetId && ownTargetId !== shown.targetId) {
          results.push({
            ...shown,
            entry: { ...entry, description: undefined },
            targetId: ownTargetId
          })
        }
        const base = (mergedByTitle.get(entry.title) ?? shown).entry
        const { description, keywords = [] } = entry
        mergedByTitle.set(entry.title, {
          ...shown,
          hasMergedTerms: true,
          entry: {
            ...base,
            keywords: [...(base.keywords ?? []), ...(description ? [description] : []), ...keywords]
          }
        })
        return
      }
      const isPane = index === 0
      const result: SettingsSearchResult = {
        key: `${section.id}\u0000${entry.title}`,
        section,
        entry,
        isPane,
        targetId: isPane
          ? section.id
          : (ownTargetId ??
            resolveAnchorId(section, entry) ??
            getSettingsTitleTargetId(entry.title))
      }
      resultByTitle.set(entry.title, result)
      results.push(result)
    })
    mergedResults.push(...mergedByTitle.values())
  }
  return [...results, ...mergedResults]
}

export function rankSettingsSearchResults(
  query: string,
  results: readonly SettingsSearchResult[]
): SettingsSearchResult[] {
  if (normalizeSettingsSearchQuery(query) === '') {
    return []
  }
  const ranked = rankSettingsSearchItems(
    query,
    results,
    (result) => result.entry,
    (result) => ({ firstEntryIsPane: result.isPane })
  ).map(({ item }) => item)
  const ownMatchSectionIds = new Set(
    ranked.filter((item) => !item.hasMergedTerms).map((item) => item.section.id)
  )
  // Merged terms must not put a page's row before a row of that page that matched by its own terms.
  const isOutranked = (item: SettingsSearchResult): boolean =>
    item.hasMergedTerms === true && ownMatchSectionIds.has(item.section.id)
  const rankedByKey = new Map<string, SettingsSearchResult>()
  for (const item of [
    ...ranked.filter((item) => !isOutranked(item)),
    ...ranked.filter(isOutranked)
  ]) {
    if (!rankedByKey.has(item.key)) {
      rankedByKey.set(item.key, item)
    }
  }
  return [...rankedByKey.values()]
}

function collectFoldedTokenRanges(folded: string, needle: string): MatchRange[] {
  const tokens = tokenizeSettingsSearchQuery(needle)
  if (!tokens) {
    return []
  }
  const wordSpans = splitSettingsSearchWordSpans(folded)
  const ordered = [...tokens].sort((a, b) => b.text.length - a.text.length)
  const used = new Set<number>()
  const ranges: MatchRange[] = []

  for (const token of ordered) {
    if (token.unsegmented) {
      const idx = folded.indexOf(token.text)
      if (idx !== -1) {
        ranges.push({ start: idx, end: idx + token.text.length })
      }
      continue
    }
    let bestIdx = -1
    let bestKind: 'exact' | 'prefix' | 'typo' | null = null
    for (let i = 0; i < wordSpans.length; i += 1) {
      if (used.has(i)) {
        continue
      }
      const word = wordSpans[i].text
      if (word === token.text) {
        bestIdx = i
        bestKind = 'exact'
        break
      }
      if (word.startsWith(token.text) && bestKind !== 'prefix') {
        bestIdx = i
        bestKind = 'prefix'
      } else if (
        bestKind === null &&
        isWithinOneSettingsSearchEdit(token.text, word, token.typoScript)
      ) {
        bestIdx = i
        bestKind = 'typo'
      }
    }
    if (bestIdx !== -1) {
      used.add(bestIdx)
      const span = wordSpans[bestIdx]
      ranges.push({
        start: span.start,
        end: bestKind === 'prefix' ? span.start + token.text.length : span.end
      })
    }
  }
  return ranges.sort((a, b) => a.start - b.start)
}

/** Range of a title's match under the ranking fold, mapped back to the original title. */
export function getSettingsSearchTitleMatchRanges(title: string, query: string): MatchRange[] {
  if (isSettingsSearchQueryTooLarge(query)) {
    return []
  }
  const needle = normalizeSettingsSearchQuery(query)
  if (needle === '') {
    return []
  }
  if (!NON_ASCII_RE.test(title)) {
    const folded = title.toLowerCase()
    const start = folded.indexOf(needle)
    if (start !== -1) {
      return [{ start, end: start + needle.length }]
    }
    return collectFoldedTokenRanges(folded, needle)
  }
  // Fold per base + trailing mark/jamo cluster so NFD accents and Hangul/Kana stay intact.
  let folded = ''
  const originalStarts: number[] = []
  const originalEnds: number[] = []
  let index = 0
  while (index < title.length) {
    const code = title.charCodeAt(index)
    let end = index + codePointLengthAt(title, index)
    while (end < title.length) {
      const nextCode = title.charCodeAt(end)
      if (isFastNonTrailingCode(nextCode)) {
        break
      }
      const nextStep = codePointLengthAt(title, end)
      if (!COMBINING_OR_HANGUL_TRAILING_RE.test(title.slice(end, end + nextStep))) {
        break
      }
      end += nextStep
    }
    const fast = end === index + 1 ? fastFoldSingleBmpChar(code, title[index]) : null
    if (fast !== null) {
      originalStarts.push(index)
      originalEnds.push(end)
      folded += fast
    } else {
      const chunk = foldSettingsSearchText(title.slice(index, end))
      for (let i = 0; i < chunk.length; i += 1) {
        originalStarts.push(index)
        originalEnds.push(end)
      }
      folded += chunk
    }
    index = end
  }
  const start = folded.indexOf(needle)
  if (start !== -1) {
    return [{ start: originalStarts[start], end: originalEnds[start + needle.length - 1] }]
  }
  return collectFoldedTokenRanges(folded, needle).map((range) => ({
    start: originalStarts[range.start],
    end: originalEnds[range.end - 1]
  }))
}
