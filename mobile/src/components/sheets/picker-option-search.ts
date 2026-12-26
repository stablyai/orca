import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../src/shared/quick-open/quick-open-path-search'

export function filterPickerOptions<T extends { label: string; subtitle?: string }>(
  options: readonly T[],
  query: string
): T[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const searchQueries = words.map(toComposedSearchQuery)
  // Each word may match the label or the subtitle, like the home Desktops search.
  return options.filter((option) => {
    const text = `${option.label} ${option.subtitle ?? ''}`.toLocaleLowerCase()
    return searchQueries.every((searchQuery) => includesComposedSearchText(text, searchQuery))
  })
}
