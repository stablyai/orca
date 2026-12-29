import { foldSearchText } from '../../../../src/shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../src/shared/quick-open/quick-open-path-search'

export function filterPickerOptions<T extends { label: string; subtitle?: string }>(
  options: readonly T[],
  query: string
): T[] {
  const searchQuery = toComposedSearchQuery(foldSearchText(query.trim()))
  return options.filter((option) =>
    includesComposedSearchText(
      foldSearchText(`${option.label} ${option.subtitle ?? ''}`),
      searchQuery
    )
  )
}
