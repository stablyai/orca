import type { GitHubIssueTimelineItem } from '../../../../shared/github/comments/comment-types'
import type { PRInfo } from '../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '../../../../shared/github/work-items/work-item-types'
import type { HostedReviewInfo } from '../../../../shared/source-control/hosted-review/hosted-review-contracts'

export const SAMPLE_STACK: PRInfo['stack'] = {
  number: 480,
  position: 2,
  size: 3,
  baseRefName: 'main',
  entries: (
    [
      [485, 'Show retry counts in the status bar', 'open', 3, 'pending', 'MERGEABLE'],
      [482, 'Add retry backoff to the sync worker', 'open', 2, 'failure', 'CONFLICTING'],
      [480, 'Extract the sync batch helper', 'merged', 1, 'success', 'MERGEABLE']
    ] as const
  ).map(([number, title, state, position, checksStatus, mergeable]) => ({
    number,
    title,
    state,
    url: `https://example.com/pull/${number}`,
    position,
    checksStatus,
    mergeable
  }))
}

const ev = (
  id: string,
  event: GitHubIssueTimelineItem['event'],
  actor: string,
  createdAt: string,
  extra?: Partial<GitHubIssueTimelineItem>
): GitHubIssueTimelineItem => ({ id, event, actor, actorAvatarUrl: '', createdAt, ...extra })

const SAMPLE_TIMELINE_EVENTS: GitHubIssueTimelineItem[] = [
  ev('ev-rr', 'review_requested', 'sample-author', '2026-01-05T07:10:00Z', {
    requestedReviewer: 'rev-one'
  }),
  ev('ev-lbl', 'labeled', 'sample-author', '2026-01-05T07:12:00Z', { labelName: 'sync' }),
  ev('ev-rev', 'reviewed', 'rev-one', '2026-01-05T08:21:00Z', { reviewState: 'changes_requested' }),
  ev('ev-c1', 'committed', 'sample-author', '2026-01-05T08:47:00Z', {
    commitSha: 'e4f8a319c2b4',
    commitMessage: 'Reset retry delay after successful push'
  })
]

export function makeFixtureGitHubDetails(review: HostedReviewInfo): GitHubWorkItemDetails {
  const u = (login: string) => ({ login, name: null, avatarUrl: '' })
  const timelineItems =
    review.state === 'merged'
      ? [
          ...SAMPLE_TIMELINE_EVENTS,
          ev('ev-merged', 'merged', 'sample-author', '2026-01-05T09:05:00Z', {
            commitSha: 'e4f8a319c2b4'
          })
        ]
      : SAMPLE_TIMELINE_EVENTS
  return {
    item: {
      ...review,
      id: review.url,
      type: 'pr',
      labels: ['sync'],
      createdAt: '2026-01-05T07:00:00Z',
      updatedAt: review.updatedAt ?? '2026-01-05T09:02:00Z',
      author: 'sample-author',
      authorAvatarUrl: '',
      headSha: 'e4f8a31',
      baseRefName: review.baseRefName ?? 'main',
      branchName: 'feature/sync-backoff',
      assignees: [u('sample-author')],
      reviewRequests: [u('rev-two')],
      latestReviews: [{ login: 'rev-one', state: 'CHANGES_REQUESTED', avatarUrl: '' }]
    },
    body: '## Summary\n\n- Retry failed sync pushes with exponential backoff and full jitter capped at 30s.\n- Reset the delay after every successful push and read the cap from `sync.retry.maxDelayMs`.',
    comments: [],
    timelineItems,
    headSha: 'e4f8a31',
    baseSha: '7c41d0e',
    checks: [],
    files: [
      { path: 'src/sync/backoff.ts', status: 'added', additions: 64, deletions: 0, isBinary: false }
    ],
    participants: [u('sample-author'), u('rev-one')]
  }
}
