import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { WorkspaceAttachment } from '../../../../../../shared/worktree/types'
import { getWorkspaceAttachmentKey } from '../../../../../../shared/workspace-attachments/workspace-attachment-normalization'
import { referenceReview, referenceWorkspace } from './workspace-reference-fixtures.test-support'
import {
  getUnstoredLiveReviewRow,
  getWorkspaceLinkedItemRows,
  isStoredLinkForReview
} from './workspace-hover-attachments'

describe('isStoredLinkForReview', () => {
  it('uses a URL-less stored PR task source before matching its number', () => {
    const stored: WorkspaceAttachment = {
      provider: 'github',
      type: 'pr',
      number: 7,
      taskSourceContext: {
        kind: 'task-source',
        provider: 'github',
        projectId: 'project',
        hostId: LOCAL_EXECUTION_HOST_ID,
        providerIdentity: { provider: 'github', owner: 'acme', repo: 'orca' }
      }
    }
    const elsewhere = referenceReview(7, { url: 'https://github.com/acme/other/pull/7' })

    expect(isStoredLinkForReview(stored, elsewhere)).toBe(false)
    expect(getUnstoredLiveReviewRow([stored], elsewhere)?.url).toBe(
      'https://github.com/acme/other/pull/7'
    )
    expect(isStoredLinkForReview(stored, referenceReview(7))).toBe(true)
    expect(getUnstoredLiveReviewRow([stored], referenceReview(7))).toBeNull()

    const provisional = {
      [getWorkspaceAttachmentKey(stored)]: {
        title: elsewhere.title,
        url: elsewhere.url,
        review: elsewhere,
        stale: true
      }
    }
    expect(isStoredLinkForReview(stored, elsewhere, provisional)).toBe(false)
    expect(getUnstoredLiveReviewRow([stored], elsewhere, provisional)?.url).toBe(
      'https://github.com/acme/other/pull/7'
    )
  })
})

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
