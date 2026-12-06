import { describe, expect, it } from 'vitest'
import { getWorkspaceAttachmentKey } from '../../../../../../shared/workspace-attachments/workspace-attachment-normalization'
import { referenceAttachment, referenceReview } from './workspace-reference-fixtures.test-support'
import { getWorktreeCardTitleReview } from './worktree-card-title-review'

const oldLink = referenceAttachment(7)
const oldMerged = referenceReview(7, { state: 'merged' })
const details = {
  [getWorkspaceAttachmentKey(oldLink)]: {
    title: oldMerged.title,
    url: oldMerged.url,
    review: oldMerged
  }
}

describe('getWorktreeCardTitleReview', () => {
  it("shows the branch's newer review when the one stored link is an older merged PR", () => {
    const newer = referenceReview(8)
    const review = getWorktreeCardTitleReview([oldLink], details, newer)
    expect(review).toBe(newer)
  })

  it('shows the stored link with its loaded state when it is the current review', () => {
    expect(getWorktreeCardTitleReview([oldLink], details, oldMerged)).toBe(oldMerged)
  })

  it('shows the stored link when the card has no review of its own', () => {
    expect(getWorktreeCardTitleReview([oldLink], details, null)).toBe(oldMerged)
  })

  it('keeps the stored link while the card review is a linked placeholder without a URL', () => {
    const placeholder = { provider: 'github' as const, number: 7, title: 'Loading PR...' }
    expect(getWorktreeCardTitleReview([oldLink], details, placeholder)).toBe(oldMerged)
  })

  it('treats a same-number review from another repository as a different review', () => {
    const elsewhere = referenceReview(7, { url: 'https://github.com/acme/other/pull/7' })
    expect(getWorktreeCardTitleReview([oldLink], details, elsewhere)).toBe(elsewhere)
  })

  it('leaves several stored links to the stack', () => {
    expect(
      getWorktreeCardTitleReview([oldLink, referenceAttachment(8)], details, referenceReview(9))
    ).toBeNull()
  })
})
