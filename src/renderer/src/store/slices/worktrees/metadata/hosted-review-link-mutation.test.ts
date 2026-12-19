import { expect, it } from 'vitest'
import type { WorkspaceAttachment } from '../../../../../../shared/worktree/types'
import { makeWorktree } from '../worktree.test-fixture'
import { hasChangedHostedReviewLinkUpdates } from './hosted-review-link-mutation'
import { getWorkspaceReviewRefreshHints } from './workspace-attachment-review-selection'

it('refreshes GitCode attachment changes even when legacy review links stay empty', () => {
  const attachment: WorkspaceAttachment = {
    provider: 'gitcode',
    type: 'pr',
    number: 42,
    url: 'https://gitcode.com/team/repo/merge_requests/42'
  }
  const worktree = makeWorktree({ id: 'repo::/tmp/wt', repoId: 'repo' })
  const linked = { ...worktree, linkedItems: [attachment] }
  const replacement = {
    linkedItems: [{ ...attachment, url: 'https://gitcode.com/another/repo/merge_requests/42' }]
  }

  expect(hasChangedHostedReviewLinkUpdates({ linkedItems: [attachment] }, worktree)).toBe(true)
  expect(hasChangedHostedReviewLinkUpdates({ linkedItems: [] }, linked)).toBe(true)
  expect(hasChangedHostedReviewLinkUpdates(replacement, linked)).toBe(true)
  expect(
    hasChangedHostedReviewLinkUpdates(
      { linkedItems: [{ ...attachment, title: 'New title' }] },
      linked
    )
  ).toBe(false)
  expect(
    getWorkspaceReviewRefreshHints({ linkedItems: [] }, linked).linkedGitCodePRUrl
  ).toBeUndefined()
  expect(getWorkspaceReviewRefreshHints(replacement, linked).linkedGitCodePRUrl).toBe(
    'https://gitcode.com/another/repo/merge_requests/42'
  )
})
