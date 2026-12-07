import { describe, expect, it } from 'vitest'

import { mapReviewCommentResponse } from './review-comment-response'

const user = { login: 'me', avatar_url: 'https://example.invalid/a.png' }

describe('mapReviewCommentResponse', () => {
  it.each([
    ['LEFT', 'LEFT'],
    ['RIGHT', 'RIGHT'],
    [undefined, undefined]
  ] as const)('maps the REST side %s to diffSide %s', async (side, diffSide) => {
    const comment = await mapReviewCommentResponse({ id: 5, user, line: 10, side }, 'body')

    expect(comment.diffSide).toBe(diffSide)
  })
})
