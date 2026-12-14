import { defaultFilter } from 'cmdk'
import {
  lowerQuickOpenText,
  toComposedSearchQuery
} from '../../../../shared/quick-open/quick-open-path-search'

/** cmdk's default ranking, retried on NFC text so a name stored decomposed (NFD) still matches. */
export function composedCommandFilter(value: string, search: string, keywords?: string[]): number {
  const score = defaultFilter(value, search, keywords)
  if (score > 0) {
    return score
  }
  // Only a non-ASCII query can gain a match from composing the text.
  const { composed } = toComposedSearchQuery(lowerQuickOpenText(search))
  return composed === null
    ? 0
    : defaultFilter(lowerQuickOpenText(value), composed, keywords?.map(lowerQuickOpenText))
}
