import { describe, expect, it } from 'vitest'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { getFolderPrBadgeOutcome } from './folder-workspace-card-pr-display'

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
