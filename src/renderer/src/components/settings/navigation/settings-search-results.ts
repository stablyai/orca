import type { MatchRange } from '../../../../../shared/palette-match/normalized-text'
import type { SettingsNavSection } from './settings-navigation-types'
import {
  foldSettingsSearchText,
  getSettingsSectionSearchEntries,
  isSettingsSearchQueryTooLarge,
  normalizeSettingsSearchQuery,
  rankSettingsSearchItems,
  type SettingsSearchEntry
} from '../search/settings-search'
import { getSettingsTitleTargetId } from '../section-layout/settings-target-highlight'

const NON_ASCII_RE = /[\u0080-\u{10ffff}]/u
// Hangul vowel/final jamo are \p{L}, not \p{M}, yet NFC composes them into the preceding syllable.
const COMBINING_OR_HANGUL_TRAILING_RE = /[\p{M}\u1160-\u11ff\ud7b0-\ud7ff]/u

// Enough to scan; past this the query is too broad to be useful.
export const SETTINGS_SEARCH_RESULT_LIMIT = 50

export type SettingsSearchResult = {
  key: string
  section: SettingsNavSection
  entry: SettingsSearchEntry
  isPane: boolean
  /** Scroll target inside the pane; the pane id itself means "show from the top". */
  targetId: string
}

export function buildSettingsSearchResults(
  sections: readonly SettingsNavSection[],
  resolveAnchorId: (section: SettingsNavSection, entry: SettingsSearchEntry) => string | undefined
): SettingsSearchResult[] {
  const results: SettingsSearchResult[] = []
  for (const section of sections) {
    const seenTitles = new Set<string>()
    getSettingsSectionSearchEntries(section).forEach((entry, index) => {
      if (seenTitles.has(entry.title)) {
        return
      }
      seenTitles.add(entry.title)
      const isPane = index === 0
      results.push({
        key: `${section.id}\u0000${entry.title}`,
        section,
        entry,
        isPane,
        targetId: isPane
          ? section.id
          : (entry.targetSectionId ??
            resolveAnchorId(section, entry) ??
            getSettingsTitleTargetId(entry.title))
      })
    })
  }
  return results
}

export function rankSettingsSearchResults(
  query: string,
  results: readonly SettingsSearchResult[]
): SettingsSearchResult[] {
  if (normalizeSettingsSearchQuery(query) === '') {
    return []
  }
  return rankSettingsSearchItems(
    query,
    results,
    (result) => result.entry,
    (result) => ({ firstEntryIsPane: result.isPane })
  ).map(({ item }) => item)
}

/** Range of a title's first match under the ranking fold, mapped back to the original title. */
export function getSettingsSearchTitleMatchRanges(title: string, query: string): MatchRange[] {
  if (isSettingsSearchQueryTooLarge(query)) {
    return []
  }
  const needle = normalizeSettingsSearchQuery(query)
  if (needle === '') {
    return []
  }
  if (!NON_ASCII_RE.test(title)) {
    const start = title.toLowerCase().indexOf(needle)
    return start === -1 ? [] : [{ start, end: start + needle.length }]
  }
  // Fold per base + trailing mark/jamo cluster so NFD accents and Hangul/Kana stay intact.
  let folded = ''
  const originalStarts: number[] = []
  const originalEnds: number[] = []
  let index = 0
  while (index < title.length) {
    const codePoint = title.codePointAt(index)
    if (codePoint === undefined) {
      break
    }
    let end = index + (codePoint > 0xffff ? 2 : 1)
    while (end < title.length) {
      const next = title.codePointAt(end)
      if (
        next === undefined ||
        !COMBINING_OR_HANGUL_TRAILING_RE.test(String.fromCodePoint(next))
      ) {
        break
      }
      end += next > 0xffff ? 2 : 1
    }
    const chunk = foldSettingsSearchText(title.slice(index, end))
    for (let i = 0; i < chunk.length; i += 1) {
      originalStarts.push(index)
      originalEnds.push(end)
    }
    folded += chunk
    index = end
  }
  const start = folded.indexOf(needle)
  if (start === -1) {
    return []
  }
  return [{ start: originalStarts[start], end: originalEnds[start + needle.length - 1] }]
}
