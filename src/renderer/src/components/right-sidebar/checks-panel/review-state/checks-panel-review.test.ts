import { describe, expect, it } from 'vitest'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type {
  HostedReviewInfo,
  HostedReviewProvider
} from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  isDetailedChecksPanelReviewProvider,
  isNonGitHubHostedReview,
  resolveChecksPanelCreateProviderInput,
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
    linkedGiteaPR: null
  }
}

describe('selectChecksPanelReview', () => {
  it.each(['bitbucket', 'azure-devops', 'gitea', 'gitlab'] as const)(
    'returns %s hosted reviews both when linked and when unlinked',
    (provider) => {
      const review = makeReview(provider, 19)
      const linkedField =
        provider === 'gitlab'
          ? { linkedGitLabMR: 19 }
          : provider === 'bitbucket'
            ? { linkedBitbucketPR: 19 }
            : provider === 'azure-devops'
              ? { linkedAzureDevOpsPR: 19 }
              : { linkedGiteaPR: 19 }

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
    { linkedGiteaPR: 10 }
  ])('never leaks a stale GitHub PR while %o is linked without a hostedReview', (linked) => {
    expect(selectChecksPanelReview({ ...emptySelection(), ...linked, pr: makeGitHubPR() })).toBe(
      null
    )
  })

  it('never selects an unsupported hosted review', () => {
    const unsupported = makeReview('unsupported', 99)
    expect(isNonGitHubHostedReview(unsupported)).toBe(false)
    expect(selectChecksPanelReview({ ...emptySelection(), hostedReview: unsupported })).toBe(null)
  })

  it('classifies detailed vs summary-only providers accurately', () => {
    expect(isDetailedChecksPanelReviewProvider('github')).toBe(true)
    expect(isDetailedChecksPanelReviewProvider('gitlab')).toBe(true)
    expect(isDetailedChecksPanelReviewProvider('bitbucket')).toBe(false)
    expect(isDetailedChecksPanelReviewProvider('azure-devops')).toBe(false)
    expect(isDetailedChecksPanelReviewProvider('gitea')).toBe(false)
    expect(isDetailedChecksPanelReviewProvider('unsupported')).toBe(false)
    expect(isDetailedChecksPanelReviewProvider(null)).toBe(false)
  })
})

describe('resolveChecksPanelCreateProviderInput', () => {
  const noLinks = {
    linkedGitLabMR: null,
    linkedBitbucketPR: null,
    linkedAzureDevOpsPR: null,
    linkedGiteaPR: null
  }

  it.each([
    ['gitlab', { ...noLinks, linkedGitLabMR: 12 }],
    ['bitbucket', { ...noLinks, linkedBitbucketPR: 12 }],
    ['azure-devops', { ...noLinks, linkedAzureDevOpsPR: 12 }],
    ['gitea', { ...noLinks, linkedGiteaPR: 12 }]
  ] as const)(
    'prefers linked %s over github, unsupported, or missing snapshots',
    (expected, links) => {
      for (const snapshotProvider of ['github', 'unsupported', undefined] as const) {
        expect(resolveChecksPanelCreateProviderInput({ snapshotProvider, ...links })).toBe(expected)
      }
    }
  )

  it('keeps an explicit non-GitHub snapshot provider', () => {
    expect(
      resolveChecksPanelCreateProviderInput({
        snapshotProvider: 'bitbucket',
        ...noLinks,
        linkedGitLabMR: 12
      })
    ).toBe('bitbucket')
  })

  it('falls back to snapshotProvider when no non-GitHub review is linked', () => {
    for (const snapshotProvider of ['github', 'unsupported', undefined] as const) {
      expect(resolveChecksPanelCreateProviderInput({ snapshotProvider, ...noLinks })).toBe(
        snapshotProvider
      )
    }
  })
})
