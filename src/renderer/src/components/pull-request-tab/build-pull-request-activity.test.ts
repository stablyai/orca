import { describe, expect, it } from 'vitest'
import type { PRCheckDetail } from '../../../../shared/github/checks/check-types'
import type {
  GitHubIssueTimelineItem,
  PRComment
} from '../../../../shared/github/comments/comment-types'
import { groupPRComments } from '../../../../shared/source-control/review-comments/pr-comment-groups'
import { buildPullRequestActivity, parseActivityTimestamp } from './build-pull-request-activity'

const makeComment = (id: number, createdAt: string, threadId?: string): PRComment => ({
  id,
  author: 'rev-one',
  authorAvatarUrl: '',
  body: `Comment ${id}`,
  createdAt,
  url: `https://example.com/c/${id}`,
  ...(threadId ? { threadId, path: 'src/a.ts', line: 10 } : {})
})

describe('buildPullRequestActivity', () => {
  it('merges opened, events, coalesced commits, check completions, and comment groups in monotonic chronological order', () => {
    const events: GitHubIssueTimelineItem[] = [
      {
        id: 'ev-merged',
        event: 'merged',
        actor: 'alice',
        actorAvatarUrl: '',
        createdAt: '2026-01-05T09:10:00Z',
        commitSha: '9999aaa'
      },
      {
        id: 'ev-c2',
        event: 'committed',
        actor: 'alice',
        actorAvatarUrl: '',
        createdAt: '2026-01-05T08:31:00Z',
        commitSha: '2222bbb'
      },
      {
        id: 'ev-c1',
        event: 'committed',
        actor: 'alice',
        actorAvatarUrl: '',
        createdAt: '2026-01-05T08:30:00Z',
        commitSha: '1111aaa'
      },
      {
        id: 'ev-rr',
        event: 'review_requested',
        actor: 'alice',
        actorAvatarUrl: '',
        createdAt: '2026-01-05T07:00:00Z',
        requestedReviewer: 'rev-one'
      }
    ]
    const commentGroups = groupPRComments([
      makeComment(2, '2026-01-05T08:45:00Z', 'thread-1'),
      makeComment(3, '2026-01-05T08:50:00Z', 'thread-1'),
      makeComment(1, '2026-01-05T07:00:00Z')
    ])
    const checks: PRCheckDetail[] = [
      {
        name: 'CI / unit tests',
        status: 'completed',
        conclusion: 'failure',
        url: 'https://example.com/runs/1',
        checkRunId: 1,
        completedAt: '2026-01-05T08:40:00Z'
      },
      {
        name: 'CI / lint',
        status: 'completed',
        conclusion: 'success',
        url: 'https://example.com/runs/2',
        checkRunId: 2,
        completedAt: '2026-01-05T08:39:00Z'
      }
    ]

    const items = buildPullRequestActivity(events, commentGroups, checks, {
      author: 'alice',
      createdAt: '2026-01-05T07:00:00Z'
    })

    // Ordering invariant: timestamps are monotonically non-decreasing.
    for (let i = 1; i < items.length; i += 1) {
      expect(parseActivityTimestamp(items[i - 1].timestamp)).toBeLessThanOrEqual(
        parseActivityTimestamp(items[i].timestamp)
      )
    }

    // At 07:00:00Z tie-breaker orders opened -> event -> comment_group; commits coalesce to 2.
    expect(items.map((item) => item.kind)).toEqual([
      'opened',
      'event',
      'comment_group',
      'commit_group',
      'check',
      'comment_group',
      'event'
    ])
    const commitGroup = items[3]
    expect(commitGroup.kind).toBe('commit_group')
    if (commitGroup.kind === 'commit_group') {
      expect(commitGroup.commits.map((c) => c.commitSha)).toEqual(['1111aaa', '2222bbb'])
      expect(commitGroup.timestamp).toBe('2026-01-05T08:31:00Z')
    }
  })

  it('emits one checks_passed summary only when all checks completed without failure', () => {
    const passing: PRCheckDetail[] = [
      {
        name: 'CI / lint',
        status: 'completed',
        conclusion: 'success',
        url: '',
        checkRunId: 1,
        completedAt: '2026-01-05T08:10:00Z'
      },
      {
        name: 'CI / build',
        status: 'completed',
        conclusion: 'success',
        url: '',
        checkRunId: 2,
        completedAt: '2026-01-05T08:15:00Z'
      }
    ]
    const allPassed = buildPullRequestActivity([], [], passing)
    expect(allPassed).toEqual([
      {
        kind: 'checks_passed',
        id: 'checks:passed:2026-01-05T08:15:00Z',
        timestamp: '2026-01-05T08:15:00Z',
        count: 2
      }
    ])

    const stillRunning = buildPullRequestActivity(
      [],
      [],
      [
        ...passing,
        { name: 'CI / e2e', status: 'in_progress', conclusion: null, url: '', checkRunId: 3 }
      ]
    )
    expect(stillRunning).toEqual([])

    const withCancelled = buildPullRequestActivity(
      [],
      [],
      [
        ...passing,
        {
          name: 'CI / deploy',
          status: 'completed',
          conclusion: 'cancelled',
          url: '',
          checkRunId: 4,
          completedAt: '2026-01-05T08:16:00Z'
        }
      ]
    )
    expect(withCancelled.map((i) => i.kind)).toEqual(['check'])

    const awaitingApproval = buildPullRequestActivity(
      [],
      [],
      [
        ...passing,
        {
          name: 'CI / approve',
          status: 'completed',
          conclusion: 'action_required',
          url: '',
          checkRunId: 5,
          completedAt: '2026-01-05T08:17:00Z'
        }
      ]
    )
    expect(awaitingApproval).toEqual([])
  })
})
