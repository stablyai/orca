import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../src/shared/quick-open/quick-open-path-search'

export function filterPickerOptions<T extends { label: string; subtitle?: string }>(
  options: readonly T[],
  query: string
): T[] {
  const searchQuery = toComposedSearchQuery(query.trim().toLocaleLowerCase())
  return options.filter((option) =>
    includesComposedSearchText(
      `${option.label} ${option.subtitle ?? ''}`.toLocaleLowerCase(),
      searchQuery
    )
  )
}
