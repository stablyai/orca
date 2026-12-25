// Share query ranking between create-menu actions and agent launch options.

import { lowerQuickOpenText } from '../../../../../shared/quick-open/quick-open-path-search'
import { foldWhitespace } from '../../../../../shared/text/whitespace-folding'

export type QueryTokenMatch = {
  allTokensMatched: boolean
  score: number
}

export function normalizeMatchQuery(value: string): string {
  const lower = lowerQuickOpenText(foldWhitespace(value))
  // Turkish İ lowercases to i + U+0307; drop the dot so it matches plain i in labels.
  return lower.includes('\u0307') ? lower.replace(/i\u0307/g, 'i') : lower
}

export function tokenizeMatchValue(value: string): string[] {
  return normalizeMatchQuery(value)
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean)
}

// Rank each query token by its best candidate: exact, then prefix, then substring.
export function scoreQueryTokens(query: string, values: readonly string[]): QueryTokenMatch {
  const candidateTokens = values.flatMap(tokenizeMatchValue)
  if (candidateTokens.length === 0) {
    return { allTokensMatched: false, score: 0 }
  }

  const queryTokens = tokenizeMatchValue(query)
  if (queryTokens.length === 0) {
    return { allTokensMatched: false, score: 0 }
  }

  let score = 0
  let allTokensMatched = true
  for (const queryToken of queryTokens) {
    let best = 0
    for (const candidateToken of candidateTokens) {
      if (candidateToken === queryToken) {
        best = Math.max(best, 3)
      } else if (candidateToken.startsWith(queryToken)) {
        best = Math.max(best, 2)
      } else if (candidateToken.includes(queryToken)) {
        best = Math.max(best, 1)
      }
    }
    if (best === 0) {
      allTokensMatched = false
    }
    score += best
  }
  return { allTokensMatched, score }
}
