import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'

export function filterPickerOptions<T extends { label: string; subtitle?: string }>(
  options: readonly T[],
  query: string
): T[] {
  const searchWords = toSearchWords(query)
  if (searchWords.length === 0) {
    return [...options]
  }
  return options.filter((option) => {
    const folded = foldSearchText(`${option.label} ${option.subtitle ?? ''}`)
    return searchWords.every((word) => includesComposedSearchText(folded, word))
  })
}
