import { defaultFilter } from 'cmdk'
import {
  composeQuickOpenText,
  toComposedSearchQuery
} from '../../../../shared/quick-open/quick-open-path-search'

const composeLowerText = (text: string): string => composeQuickOpenText(text.toLowerCase())

/** cmdk's default ranking, retried on NFC text so a name stored decomposed (NFD) still matches. */
export function composedCommandFilter(value: string, search: string, keywords?: string[]): number {
  const score = defaultFilter(value, search, keywords)
  if (score > 0) {
    return score
  }
  // Only a non-ASCII query can gain a match from composing the text.
  const { composed } = toComposedSearchQuery(search)
  return composed === null
    ? 0
    : defaultFilter(composeLowerText(value), composed, keywords?.map(composeLowerText))
}
