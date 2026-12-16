import { defaultFilter } from 'cmdk'
import {
  type ComposedSearchQuery,
  composeQuickOpenText,
  lowerQuickOpenText,
  toComposedSearchQuery
} from '../../../../shared/quick-open/composed-search-text'

const composeLowerText = (text: string): string => composeQuickOpenText(text.toLowerCase())

// cmdk calls the filter once per row with the same search; build its composed form once per search.
let memoSearch = ''
let memoQuery = toComposedSearchQuery('')

function composedSearch(search: string): ComposedSearchQuery {
  if (search !== memoSearch) {
    memoSearch = search
    memoQuery = toComposedSearchQuery(search)
  }
  return memoQuery
}

/** cmdk's default ranking, retried on NFC text so a name stored decomposed (NFD) still matches. */
export function composedCommandFilter(value: string, search: string, keywords?: string[]): number {
  const score = defaultFilter(value, search, keywords)
  if (score > 0) {
    return score
  }
  // Only a non-ASCII query can gain a match from composing the text.
  const { composed, foldSigma } = composedSearch(search)
  if (composed === null) {
    return 0
  }
  const compose = foldSigma ? lowerQuickOpenText : composeLowerText
  return defaultFilter(compose(value), composed, keywords?.map(compose))
}
