import { foldSearchText } from '../../../../src/shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../src/shared/quick-open/quick-open-path-search'

export function filterPickerOptions<T extends { label: string; subtitle?: string }>(
  options: readonly T[],
  query: string
): T[] {
  const words = foldSearchText(query.trim()).split(/\s+/).filter(Boolean)
  const searchQueries = words.map(toComposedSearchQuery)
  // Each word may match the label or the subtitle, like the home Desktops search.
  return options.filter((option) => {
    const text = foldSearchText(`${option.label} ${option.subtitle ?? ''}`)
    return searchQueries.every((searchQuery) => includesComposedSearchText(text, searchQuery))
  })
}
