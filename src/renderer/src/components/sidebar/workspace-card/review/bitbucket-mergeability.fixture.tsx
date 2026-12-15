import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { referenceRepo, referenceWorkspace } from './workspace-reference-fixtures.test-support'
import { WorktreeCardLinkedItemsSection } from './WorktreeCardLinkedItemsSection'

const review: HostedReviewInfo = {
  provider: 'bitbucket',
  number: 42,
  title: 'Update checkout',
  state: 'open',
  url: 'https://bitbucket.org/seeded/widgets/pull-requests/42',
  status: 'success',
  updatedAt: '2026-12-16',
  mergeable: 'CONFLICTING',
  baseRefName: 'main',
  bitbucketMergeability: {
    state: 'blocked',
    complete: true,
    checks: [
      {
        type: 'git_mergeability_check',
        label: 'Git mergeability',
        detail: 'Source and destination branches have merge conflicts.',
        blocking: true,
        status: 'FAILED',
        conflicts: true
      },
      {
        type: 'standard_merge_check',
        label: 'minimum approvals',
        detail: 'Required minimum approvals: 2. Current approval count: 1.',
        blocking: true,
        status: 'FAILED',
        conflicts: false
      },
      {
        type: 'custom_pre_merge_check',
        label: 'Security scan',
        detail: 'Dependency review recommended.',
        blocking: false,
        status: 'FAILED',
        conflicts: false
      }
    ]
  }
}
const workspace = {
  ...referenceWorkspace,
  linkedPR: null,
  linkedBitbucketPR: 42,
  linkedItems: [
    { provider: 'bitbucket' as const, type: 'pr' as const, number: 42, url: review.url }
  ]
}
function renderReview(value: HostedReviewInfo) {
  return (
    <div className="bg-background p-3 text-foreground">
      <WorktreeCardLinkedItemsSection
        workspace={workspace}
        review={value}
        showItems
        filter="reviews"
      />
    </div>
  )
}

export const blocked = defineFixture({
  width: 360,
  store: {
    repos: [
      {
        ...referenceRepo,
        gitRemoteIdentity: {
          canonicalKey: 'bitbucket.org/seeded/widgets',
          remoteName: 'origin',
          remoteUrl: 'https://bitbucket.org/seeded/widgets.git'
        }
      }
    ]
  },
  render: () => renderReview(review)
})

export const unreadable = defineFixture({
  ...blocked,
  render: () => renderReview({ ...review, mergeable: 'UNKNOWN', bitbucketMergeability: undefined })
})

export const stateAndQueue = defineFixture({
  ...blocked,
  render: () =>
    renderReview({
      ...review,
      mergeable: 'UNKNOWN',
      bitbucketMergeability: {
        state: 'blocked',
        complete: true,
        checks: [
          {
            type: 'pullrequest_state_check',
            label: 'Pull request state',
            detail: 'OPEN',
            status: 'FAILED',
            blocking: true,
            conflicts: false
          },
          {
            type: 'merge_queue_check',
            label: 'Merge queue',
            detail: 'Main queue · DRAINING · Already queued',
            status: 'FAILED',
            blocking: true,
            conflicts: false
          }
        ]
      }
    })
})
