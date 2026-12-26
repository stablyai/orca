import { isClipboardTextByteLengthOverLimit } from '../../../../../shared/clipboard/clipboard-text'
import { foldDottedI } from '#shared/palette-match/normalized-text'
import {
  composeQuickOpenText,
  toComposedSearchQuery
} from '../../../../../shared/quick-open/quick-open-path-search'

export const SETTINGS_FORM_OPTION_QUERY_MAX_BYTES = 2 * 1024

export function isSettingsFormOptionQueryTooLarge(
  query: string,
  maxBytes = SETTINGS_FORM_OPTION_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export function normalizeSettingsFormOptionQuery(query: string): string | null {
  if (isSettingsFormOptionQueryTooLarge(query)) {
    return null
  }
  const trimmed = query.trim()
  return foldDottedI(trimmed.normalize('NFC').toLowerCase())
}

/** Keeps options whose label, keywords or group heading contain every query term; drops empty groups. */
export function filterSearchableSelectGroups<
  TOption extends { label: string; keywords?: readonly string[] },
  TGroup extends { heading?: string; options: readonly TOption[] }
>(groups: readonly TGroup[], query: string): TGroup[] {
  const normalizedQuery = normalizeSettingsFormOptionQuery(query)
  if (normalizedQuery === null) {
    return []
  }
  const terms = normalizedQuery.split(/\s+/).filter(Boolean).map(toComposedSearchQuery)
  if (terms.length === 0) {
    return groups.filter((group) => group.options.length > 0)
  }
  return groups.flatMap((group) => {
    const options = group.options.filter((option) => {
      const text = foldDottedI(
        `${option.label} ${option.keywords?.join(' ') ?? ''} ${group.heading ?? ''}`
          .normalize('NFC')
          .toLowerCase()
      )
      // Compose the row at most once, and only when a non-ASCII term misses the plain text.
      let composedText: string | undefined
      return terms.every(({ lower, composed }) => {
        if (text.includes(lower)) {
          return true
        }
        if (composed === null) {
          return false
        }
        composedText ??= composeQuickOpenText(text)
        return (composed !== lower || composedText !== text) && composedText.includes(composed)
      })
    })
    return options.length > 0 ? [{ ...group, options }] : []
  })
}
