import { describe, expect, it } from 'vitest'
import { getWorkspaceAttachmentKey } from '../../../../../../shared/workspace-attachments/workspace-attachment-normalization'
import { referenceReview, referenceWorkspace } from './workspace-reference-fixtures.test-support'
import { getUnstoredLiveReviewRow, getWorkspaceLinkedItemRows } from './workspace-hover-attachments'

describe('getWorkspaceLinkedItemRows', () => {
  it('keeps a URL-less stored PR on the review it loaded when the live PR is from another repository', () => {
    const bare = { provider: 'github' as const, type: 'pr' as const, number: 7 }
    const issue = { provider: 'github' as const, type: 'issue' as const, number: 3 }
    const workspace = { ...referenceWorkspace, linkedPR: null, linkedItems: [bare, issue] }
    const stored = referenceReview(7, { state: 'merged' })
    const referenceDetails = {
      [getWorkspaceAttachmentKey(bare)]: { title: stored.title, url: stored.url, review: stored }
    }
    const live = referenceReview(7, { url: 'https://github.com/acme/other/pull/7' })

    const rows = getWorkspaceLinkedItemRows(workspace, { review: live }, referenceDetails)
    const storedRow = rows.find((row) => row.item.type === 'pr')!
    const liveRow = getUnstoredLiveReviewRow(workspace.linkedItems, live, referenceDetails)!

    expect(storedRow.url).toBe('https://github.com/acme/orca/pull/7')
    expect(storedRow.live).toBe(stored)
    expect(liveRow.url).toBe('https://github.com/acme/other/pull/7')
    expect(liveRow.key).not.toBe(storedRow.key)
  })
})
