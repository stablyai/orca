import { describe, expect, it } from 'vitest'
import type { HostedReviewInfo } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import type { CheckStatus } from '../../shared/github/pull-requests/pull-request-types'
import {
  isGitHubMergeabilityComputing,
  resolveGitHubPRMergeState
} from '../../shared/github/pull-requests/merge/pull-request-merge-state'
import { mapAzureDevOpsPullRequest } from '../azure-devops/pull-request-mappers'
import { mapBitbucketPullRequest } from '../bitbucket/pull-request-mappers'
import { mapGiteaPullRequest } from '../gitea/pull-request-mappers'
import {
  mapAzureDevOpsReview,
  mapBitbucketReview,
  mapGitHubReview,
  mapGiteaReview
} from './forge-review-mappers'

// The sidebar resolves every non-GitLab review this way.
function mergeState(review: HostedReviewInfo) {
  const input = {
    state: review.state,
    mergeable: review.mergeable,
    mergeableUnreported: review.mergeableUnreported,
    mergeStateStatus: review.mergeStateStatus,
    checksStatus: review.status
  }
  return { ...resolveGitHubPRMergeState(input), computing: isGitHubMergeabilityComputing(input) }
}

const unreported: Record<string, (status: CheckStatus) => HostedReviewInfo> = {
  bitbucket: (status) =>
    mapBitbucketReview(
      mapBitbucketPullRequest(
        { id: 7, title: 'PR', state: 'OPEN', links: { html: { href: 'https://bb.test/pr/7' } } },
        status
      )!
    ),
  'azure-devops': (status) =>
    mapAzureDevOpsReview(
      mapAzureDevOpsPullRequest(
        { pullRequestId: 7, title: 'PR', status: 'active', mergeStatus: 'queued' },
        status,
        'https://dev.azure.test/org/project/_git/repo'
      )!
    ),
  gitea: (status) =>
    mapGiteaReview(
      mapGiteaPullRequest(
        { number: 7, title: 'PR', state: 'open', html_url: 'https://gitea.test/pr/7' },
        status
      )!
    )
}

describe('provider mergeability that is not reported', () => {
  for (const [provider, review] of Object.entries(unreported)) {
    it(`${provider} keeps the checks fallback and never reads as GitHub still computing`, () => {
      expect(mergeState(review('success'))).toMatchObject({
        kind: 'checks_passed',
        directMergeAvailable: true,
        computing: false
      })
      expect(mergeState(review('pending'))).toMatchObject({ kind: 'checking', computing: false })
    })
  }

  it('github UNKNOWN is still computing even with passing checks', () => {
    const review = mapGitHubReview({
      number: 7,
      title: 'PR',
      state: 'open',
      url: 'https://github.com/o/r/pull/7',
      checksStatus: 'success',
      updatedAt: '',
      mergeable: 'UNKNOWN',
      mergeStateStatus: 'UNKNOWN'
    })
    expect(mergeState(review)).toMatchObject({
      kind: 'checking',
      directMergeAvailable: false,
      computing: true
    })
  })
})
