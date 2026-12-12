import { beforeEach, describe, expect, it, vi } from 'vitest'

const { ghExecFileAsyncMock } = vi.hoisted(() => ({
  ghExecFileAsyncMock: vi.fn()
}))

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: ghExecFileAsyncMock
}))
vi.mock('../api/rate-limit', () => ({
  repositoryRateLimitGuard: () => ({ blocked: false }),
  noteRepositoryRateLimitSpend: vi.fn()
}))

import {
  getIssueTimelineItems,
  mapRestTimelineEvent,
  type RestTimelineEvent
} from './issue-timeline'

describe('mapRestTimelineEvent', () => {
  it('maps real GitHub REST PR timeline JSON payloads to expected timeline items', () => {
    const alice = { login: 'alice', avatar_url: 'https://avatars.example.com/alice' }
    const revOne = { login: 'rev-one', avatar_url: 'https://avatars.example.com/rev-one' }
    const ev = (
      id: number,
      node_id: string,
      event: string,
      created_at: string,
      extra?: Partial<RestTimelineEvent>
    ): RestTimelineEvent => ({ id, node_id, event, created_at, actor: alice, ...extra })

    const rawEvents: RestTimelineEvent[] = [
      {
        event: 'committed',
        sha: 'e4f8a319c2b47766554433221100aabbccddeeff',
        node_id: 'C_kwDOA123',
        html_url:
          'https://github.com/sample-org/sample-repo/commit/e4f8a319c2b47766554433221100aabbccddeeff',
        message: 'Reset retry delay after push\n\nFixes backoff cap sticking after recovery.',
        author: { name: 'Alice Dev', email: 'alice@example.com', date: '2026-01-05T07:05:00Z' },
        committer: { name: 'Alice Dev', email: 'alice@example.com', date: '2026-01-05T07:06:00Z' }
      },
      ev(101, 'RRE_101', 'review_requested', '2026-01-05T07:10:00Z', {
        requested_reviewer: revOne
      }),
      ev(102, 'RRE_102', 'review_requested', '2026-01-05T07:11:00Z', {
        requested_team: { name: 'Core Reviewers', slug: 'core-reviewers' }
      }),
      ev(103, 'LE_103', 'labeled', '2026-01-05T07:12:00Z', {
        label: { name: 'sync', color: '0e8a16' }
      }),
      ev(104, 'AE_104', 'assigned', '2026-01-05T07:13:00Z', { assignee: alice }),
      {
        id: 105,
        node_id: 'PRR_105',
        event: 'reviewed',
        state: 'changes_requested',
        submitted_at: '2026-01-05T08:20:00Z',
        user: revOne
      },
      {
        id: 106,
        node_id: 'PRR_pending',
        event: 'reviewed',
        state: 'pending',
        submitted_at: '2026-01-05T08:21:00Z',
        user: { login: 'rev-two', avatar_url: '' }
      },
      ev(107, 'HRFP_107', 'head_ref_force_pushed', '2026-01-05T08:30:00Z', {
        commit_id: 'a1b2c3d4'
      }),
      ev(108, 'CTD_108', 'convert_to_draft', '2026-01-05T08:35:00Z'),
      ev(109, 'RFR_109', 'ready_for_review', '2026-01-05T08:40:00Z'),
      ev(110, 'ME_110', 'merged', '2026-01-05T09:05:00Z', { commit_id: '99887766' }),
      ev(111, 'SUB_111', 'subscribed', '2026-01-05T09:06:00Z')
    ]

    const mapped = rawEvents
      .map((event) => mapRestTimelineEvent(event, { includePullRequestEvents: true }))
      .filter((item) => item !== null)

    expect(mapped).toEqual([
      {
        id: 'C_kwDOA123',
        event: 'committed',
        actor: 'Alice Dev',
        actorAvatarUrl: '',
        createdAt: '2026-01-05T07:06:00Z',
        commitSha: 'e4f8a319c2b47766554433221100aabbccddeeff',
        commitMessage: 'Reset retry delay after push',
        commitUrl:
          'https://github.com/sample-org/sample-repo/commit/e4f8a319c2b47766554433221100aabbccddeeff'
      },
      {
        id: 'RRE_101',
        event: 'review_requested',
        actor: 'alice',
        actorAvatarUrl: 'https://avatars.example.com/alice',
        createdAt: '2026-01-05T07:10:00Z',
        requestedReviewer: 'rev-one'
      },
      {
        id: 'RRE_102',
        event: 'review_requested',
        actor: 'alice',
        actorAvatarUrl: 'https://avatars.example.com/alice',
        createdAt: '2026-01-05T07:11:00Z',
        requestedReviewer: 'Core Reviewers'
      },
      {
        id: 'LE_103',
        event: 'labeled',
        actor: 'alice',
        actorAvatarUrl: 'https://avatars.example.com/alice',
        createdAt: '2026-01-05T07:12:00Z',
        labelName: 'sync',
        labelColor: '0e8a16'
      },
      {
        id: 'AE_104',
        event: 'assigned',
        actor: 'alice',
        actorAvatarUrl: 'https://avatars.example.com/alice',
        createdAt: '2026-01-05T07:13:00Z',
        assignee: 'alice'
      },
      {
        id: 'PRR_105',
        event: 'reviewed',
        actor: 'rev-one',
        actorAvatarUrl: 'https://avatars.example.com/rev-one',
        createdAt: '2026-01-05T08:20:00Z',
        reviewState: 'changes_requested'
      },
      {
        id: 'HRFP_107',
        event: 'head_ref_force_pushed',
        actor: 'alice',
        actorAvatarUrl: 'https://avatars.example.com/alice',
        createdAt: '2026-01-05T08:30:00Z',
        commitSha: 'a1b2c3d4'
      },
      {
        id: 'CTD_108',
        event: 'convert_to_draft',
        actor: 'alice',
        actorAvatarUrl: 'https://avatars.example.com/alice',
        createdAt: '2026-01-05T08:35:00Z'
      },
      {
        id: 'RFR_109',
        event: 'ready_for_review',
        actor: 'alice',
        actorAvatarUrl: 'https://avatars.example.com/alice',
        createdAt: '2026-01-05T08:40:00Z'
      },
      {
        id: 'ME_110',
        event: 'merged',
        actor: 'alice',
        actorAvatarUrl: 'https://avatars.example.com/alice',
        createdAt: '2026-01-05T09:05:00Z',
        commitSha: '99887766'
      }
    ])

    // Default issue mode omits PR-only and labeled events so existing issue dialogs stay unchanged.
    expect(
      rawEvents.map((event) => mapRestTimelineEvent(event)).filter((item) => item !== null)
    ).toEqual([
      {
        id: 'AE_104',
        event: 'assigned',
        actor: 'alice',
        actorAvatarUrl: 'https://avatars.example.com/alice',
        createdAt: '2026-01-05T07:13:00Z',
        assignee: 'alice'
      }
    ])
  })
})

describe('getIssueTimelineItems page bound', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('bounds pagination to maxPages even when every page contains 100 unsupported events', async () => {
    const unsupportedPage = Array.from({ length: 100 }, (_, i) =>
      JSON.stringify({ id: i, event: 'commented', created_at: '2026-01-05T08:00:00Z' })
    ).join('\n')
    ghExecFileAsyncMock.mockResolvedValue({ stdout: unsupportedPage })

    await getIssueTimelineItems({ owner: 'sample-org', repo: 'sample-repo' }, 42, {}, false, {
      includePullRequestEvents: true,
      maxPages: 1
    })
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(1)

    ghExecFileAsyncMock.mockClear()
    await getIssueTimelineItems({ owner: 'sample-org', repo: 'sample-repo' }, 42, {}, false)
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(3)
  })
})
