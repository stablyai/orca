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
  return options.filter((option) => {
    const text = foldSearchText(`${option.label}\n${option.subtitle ?? ''}`)
    return searchWords.every((word) => includesComposedSearchText(text, word))
  })
}
