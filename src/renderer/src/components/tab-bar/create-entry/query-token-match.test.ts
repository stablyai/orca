import { describe, expect, it } from 'vitest'
import { scoreQueryTokens } from './query-token-match'

describe('scoreQueryTokens', () => {
  it('matches an all-caps Greek name typed in lowercase', () => {
    // Σ lowercases to final ς at the end of a word, but typing the lowercase word gives σ.
    expect(scoreQueryTokens('οδηγιεσ', ['ΟΔΗΓΙΕΣ']).allTokensMatched).toBe(true)
  })
})
