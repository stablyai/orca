import { describe, expect, it } from 'vitest'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { AppState } from '@/store/types'
import {
  getFolderPrBadgeOutcome,
  getFolderWorkspaceCardPrDisplay
} from './folder-workspace-card-pr-display'
import { getCardReviewReferenceRequest } from './worktree-card-current-review'
import { getWorktreeReviewCacheKeys } from './worktree-card-pr-derivation'
import {
  referenceRepo,
  referenceReview,
  referenceWorkspace
} from './workspace-reference-fixtures.test-support'

function review(overrides: Partial<HostedReviewInfo>): HostedReviewInfo {
  return {
    provider: 'github',
    number: 1,
    title: 'PR',
    state: 'open',
    url: 'https://github.com/o/r/pull/1',
    status: 'success',
    updatedAt: '2026-01-01T00:00:00Z',
    mergeable: 'MERGEABLE',
    ...overrides
  }
}

describe('folder PR badge rollup', () => {
  it('fails on a conflicting PR even when its checks pass', () => {
    expect(getFolderPrBadgeOutcome([review({}), review({ mergeable: 'CONFLICTING' })])).toBe(
      'failure'
    )
  })

  it('leaves closed PRs out, as the badge count does', () => {
    expect(getFolderPrBadgeOutcome([review({}), review({ state: 'closed' })])).toBe('success')
    expect(getFolderPrBadgeOutcome([review({ state: 'closed' })])).toBe('neutral')
  })

  it('ranks failure over pending over passing, and merged PRs pass', () => {
    const merged = review({ state: 'merged', status: 'neutral' })
    expect(getFolderPrBadgeOutcome([review({ status: 'pending' }), merged])).toBe('pending')
    expect(getFolderPrBadgeOutcome([merged])).toBe('success')
    expect(getFolderPrBadgeOutcome([])).toBe('neutral')
  })
})

describe('folder workspace card review', () => {
  it('uses the merged linked read when the branch read is still open', () => {
    const child = referenceWorkspace
    const branch = referenceReview(7)
    const linked = referenceReview(7, { state: 'merged' })
    const { hostedReviewCacheKey } = getWorktreeReviewCacheKeys(child, referenceRepo, undefined)
    const request = getCardReviewReferenceRequest(child, referenceRepo, branch)
    expect(hostedReviewCacheKey).not.toBe('')
    expect(request).not.toBeNull()
    const hostedReviewCache: AppState['hostedReviewCache'] = {
      [hostedReviewCacheKey]: { data: branch, fetchedAt: 1 },
      [request!.key]: { data: linked, fetchedAt: 2 }
    }
    const display = getFolderWorkspaceCardPrDisplay({
      folderIdentity: 'folder',
      childrenByParentIdentity: new Map([['folder', [child]]]),
      repoMap: new Map([[referenceRepo.id, referenceRepo]]),
      hostedReviewCache,
      prCache: {}
    })
    expect(display?.state).toBe('merged')
  })
})
