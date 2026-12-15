import { describe, expect, it } from 'vitest'
import { formatMarkdownReviewCardQuote } from './markdown-review-notes'

describe('markdown review card quote truncation', () => {
  it.each([
    [`${'a'.repeat(55)}👨‍👩‍👧‍👦`, `${'a'.repeat(55)}...`],
    [`${'a'.repeat(56)}éxyz`, `${'a'.repeat(56)}...`]
  ])('keeps a grapheme cluster whole before the 60-unit cap', (text, expected) => {
    expect(formatMarkdownReviewCardQuote(text)).toBe(expected)
  })
})
