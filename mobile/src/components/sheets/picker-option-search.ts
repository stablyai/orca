import { foldSearchText } from '../../../../src/shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../src/shared/quick-open/quick-open-path-search'

export function filterPickerOptions<T extends { label: string; subtitle?: string }>(
  options: readonly T[],
  query: string
): T[] {
  // Each word may match the label or the subtitle, like the home Desktops search.
  const matches = searchWordsMatcher(query)
  return options.filter((option) => matches(`${option.label} ${option.subtitle ?? ''}`))
}

/** Whether a text holds every typed word, ignoring case and Unicode composition. */
export function searchWordsMatcher(query: string): (text: string) => boolean {
  const words = foldSearchText(query.trim()).split(/\s+/).filter(Boolean)
  const searchQueries = words.map(toComposedSearchQuery)
  return (rawText) => {
    const text = foldSearchText(rawText)
    return searchQueries.every((searchQuery) => includesComposedSearchText(text, searchQuery))
  }
}
