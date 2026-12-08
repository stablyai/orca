import { expect, it } from 'vitest'
import { getMarkdownReviewHighlightedText } from './markdown-review-notes'

it('captures the selected review lines across CR, CRLF and LF boundaries', () => {
  expect(
    getMarkdownReviewHighlightedText('first\rsecond\r\nthird\nfourth', {
      startLine: 2,
      lineNumber: 3
    })
  ).toBe('second\nthird')
})
