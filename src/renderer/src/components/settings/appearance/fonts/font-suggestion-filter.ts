import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  composeQuickOpenText,
  includesComposedSearchText,
  toComposedSearchQuery,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import { normalizeSettingsFormOptionQuery } from '../../form-controls/settings-form-option-filter'

const FONT_SUGGESTION_RENDER_LIMIT = 320

type RenderedFontSuggestion = {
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

  const { lower, composed } = toComposedSearchQuery(foldSearchText(normalizedQuery))
  const words = toSearchWords(normalizedQuery)
  const startsWith: string[] = []
  const includes: string[] = []
  for (const font of suggestions) {
    const normalizedFont = foldSearchText(font || defaultOptionLabel)
    if (normalizedFont.startsWith(lower)) {
      startsWith.push(font)
      continue
    }
    if (composed !== null) {
      const composedFont = composeQuickOpenText(normalizedFont)
      if (composedFont.startsWith(composed)) {
        startsWith.push(font)
        continue
      }
    }
    if (words.every((word) => includesComposedSearchText(normalizedFont, word))) {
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
