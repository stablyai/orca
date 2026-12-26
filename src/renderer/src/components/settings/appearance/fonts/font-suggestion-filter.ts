import {
  composeQuickOpenText,
  toComposedSearchQuery
} from '../../../../../../shared/quick-open/quick-open-path-search'
import { foldDottedI } from '#shared/palette-match/normalized-text'
import { normalizeSettingsFormOptionQuery } from '../../form-controls/settings-form-option-filter'

export const FONT_SUGGESTION_RENDER_LIMIT = 320

export type RenderedFontSuggestion = {
  font: string
  sourceIndex: number
}

export function filterFontSuggestions(
  suggestions: readonly string[],
  query: string,
  defaultOptionLabel = ''
): string[] {
  const normalizedQuery = normalizeSettingsFormOptionQuery(query)
  if (normalizedQuery === null) {
    return []
  }
  if (!normalizedQuery) {
    return [...suggestions]
  }

  const { lower, composed } = toComposedSearchQuery(normalizedQuery)
  const startsWith: string[] = []
  const includes: string[] = []
  for (const font of suggestions) {
    const normalizedFont = foldDottedI((font || defaultOptionLabel).normalize('NFC').toLowerCase())
    if (normalizedFont.startsWith(lower)) {
      startsWith.push(font)
      continue
    }
    if (composed === null) {
      if (normalizedFont.includes(lower)) {
        includes.push(font)
      }
      continue
    }
    // One composition serves both the prefix and the contains check.
    const composedFont = composeQuickOpenText(normalizedFont)
    if (composedFont.startsWith(composed)) {
      startsWith.push(font)
    } else if (
      normalizedFont.includes(lower) ||
      ((composed !== lower || composedFont !== normalizedFont) && composedFont.includes(composed))
    ) {
      includes.push(font)
    }
  }
  return [...startsWith, ...includes]
}

export function getRenderedFontSuggestions(
  suggestions: readonly string[],
  highlightedIndex: number,
  limit = FONT_SUGGESTION_RENDER_LIMIT
): RenderedFontSuggestion[] {
  const cappedLength = Math.min(suggestions.length, limit)
  if (cappedLength <= 0) {
    return []
  }

  const sourceIndexes = Array.from({ length: cappedLength }, (_value, index) => index)
  if (highlightedIndex >= cappedLength && highlightedIndex < suggestions.length) {
    sourceIndexes[cappedLength - 1] = highlightedIndex
  }
  return sourceIndexes.map((sourceIndex) => ({ font: suggestions[sourceIndex] ?? '', sourceIndex }))
}
