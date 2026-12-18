import { describe, expect, it } from 'vitest'
import { githubPrForBranchSchema } from './github-pr-read-reply-schema'

describe('githubPrForBranchSchema', () => {
  it('keeps the base identity a mergeability answer is checked against', () => {
    const reply = githubPrForBranchSchema.parse({
      kind: 'found',
      pr: { number: 7, state: 'open', headSha: 'h1', baseSha: 'b1', baseRefName: 'main' }
    })
    expect(reply).toMatchObject({
      kind: 'found',
      pr: { headSha: 'h1', baseSha: 'b1', baseRefName: 'main' }
    })
  })
})
