import { describe, expect, it } from 'vitest'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type {
  HostedReviewInfo,
  HostedReviewProvider
} from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  selectChecksPanelReview,
  type ChecksPanelReviewSelectionInput
} from './checks-panel-review'

function makeReview(provider: HostedReviewProvider, number = 42): HostedReviewInfo {
  return {
    provider,
    number,
    title: 'Fix checks panel rendering',
    state: 'open',
    url: `https://example.test/review/${number}`,
    status: 'success',
    updatedAt: '2026-12-20T00:00:00Z',
    mergeable: 'MERGEABLE'
  }
}

function makeGitHubPR(number = 7): PRInfo {
  return {
    number,
    title: 'Stale GitHub PR',
    state: 'open',
    url: `https://github.com/acme/repo/pull/${number}`,
    checksStatus: 'pending',
    updatedAt: '2026-12-20T00:00:00Z',
    mergeable: 'MERGEABLE'
  }
}

function emptySelection(): ChecksPanelReviewSelectionInput {
  return {
    hostedReview: null,
    pr: null,
    linkedPR: null,
    suppressedGitHubPR: null,
    linkedGitLabMR: null,
    linkedBitbucketPR: null,
    linkedAzureDevOpsPR: null,
    linkedGiteaPR: null,
    linkedAtomGitPR: null
  }
}

describe('selectChecksPanelReview', () => {
  it.each([
    ['bitbucket', { linkedBitbucketPR: 19 }],
    ['azure-devops', { linkedAzureDevOpsPR: 19 }],
    ['gitea', { linkedGiteaPR: 19 }],
    ['atomgit', { linkedAtomGitPR: 21 }],
    ['gitlab', { linkedGitLabMR: 19 }]
  ] as const)(
    'returns %s hosted reviews both when linked and when unlinked',
    (provider, linkedField) => {
      const review = makeReview(provider, 19)

      expect(selectChecksPanelReview({ ...emptySelection(), hostedReview: review })).toBe(review)
      expect(
        selectChecksPanelReview({
          ...emptySelection(),
          ...linkedField,
          hostedReview: review,
          pr: makeGitHubPR()
        })
      ).toBe(review)
    }
  )

  it.each([
    { linkedGitLabMR: 10 },
    { linkedBitbucketPR: 10 },
    { linkedAzureDevOpsPR: 10 },
    { linkedGiteaPR: 10 },
    { linkedAtomGitPR: 12 }
  ])('never leaks a stale GitHub PR while %o is linked without a hostedReview', (linked) => {
    expect(selectChecksPanelReview({ ...emptySelection(), ...linked, pr: makeGitHubPR() })).toBe(
      null
    )
  })

  it('never selects an unsupported hosted review', () => {
    const unsupported = makeReview('unsupported', 99)
    expect(selectChecksPanelReview({ ...emptySelection(), hostedReview: unsupported })).toBe(null)
  })
})
