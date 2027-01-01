import { expect, it } from 'vitest'
import { readHostedReviewBranchCache } from './hosted-review-branch-cache'

it('shares one lookup across queue priorities but not across distros', async () => {
  let lookups = 0
  const read = (localGitExecOptions: {
    wslDistro?: string
    admissionTier?: 'interactive' | 'background'
  }) =>
    readHostedReviewBranchCache(
      { repoPath: '/repo', executionHostId: 'local', branch: 'feature', localGitExecOptions },
      { headOid: null },
      async () => {
        lookups += 1
        return null
      }
    )

  await Promise.all([read({ admissionTier: 'background' }), read({ admissionTier: 'interactive' })])
  await read({})
  expect(lookups).toBe(1)
  await read({ wslDistro: 'Ubuntu' })
  expect(lookups).toBe(2)
})
