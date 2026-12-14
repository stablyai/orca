import { defaultFilter } from 'cmdk'
import { NON_ASCII, lowerQuickOpenText } from '../../../../shared/quick-open/quick-open-path-search'

/** cmdk's default ranking, retried on composed lowercase text so NFD names and a word-final capital sigma still match. */
export function composedCommandFilter(value: string, search: string, keywords?: string[]): number {
  const score = defaultFilter(value, search, keywords)
  // Only a non-ASCII query can gain a match from composing or folding the text.
  if (score > 0 || !NON_ASCII.test(search)) {
    return score
  }
  return defaultFilter(
    lowerQuickOpenText(value),
    lowerQuickOpenText(search),
    keywords?.map(lowerQuickOpenText)
  )
}
