import { describe, expect, it } from 'vitest'
import { mapRestTimelineEvent, type RestTimelineEvent } from './issue-timeline'

describe('mapRestTimelineEvent', () => {
  it('maps real GitHub REST PR timeline JSON payloads to expected timeline items', () => {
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
      {
        id: 101,
        node_id: 'RRE_101',
        event: 'review_requested',
        created_at: '2026-01-05T07:10:00Z',
        actor: { login: 'alice', avatar_url: 'https://avatars.example.com/alice' },
        requested_reviewer: { login: 'rev-one', avatar_url: 'https://avatars.example.com/rev-one' }
      },
      {
        id: 102,
        node_id: 'RRE_102',
        event: 'review_requested',
        created_at: '2026-01-05T07:11:00Z',
        actor: { login: 'alice', avatar_url: 'https://avatars.example.com/alice' },
        requested_team: { name: 'Core Reviewers', slug: 'core-reviewers' }
      },
      {
        id: 103,
        node_id: 'LE_103',
        event: 'labeled',
        created_at: '2026-01-05T07:12:00Z',
        actor: { login: 'alice', avatar_url: 'https://avatars.example.com/alice' },
        label: { name: 'sync', color: '0e8a16' }
      },
      {
        id: 104,
        node_id: 'AE_104',
        event: 'assigned',
        created_at: '2026-01-05T07:13:00Z',
        actor: { login: 'alice', avatar_url: 'https://avatars.example.com/alice' },
        assignee: { login: 'alice', avatar_url: 'https://avatars.example.com/alice' }
      },
      {
        id: 105,
        node_id: 'PRR_105',
        event: 'reviewed',
        state: 'changes_requested',
        submitted_at: '2026-01-05T08:20:00Z',
        user: { login: 'rev-one', avatar_url: 'https://avatars.example.com/rev-one' }
      },
      {
        id: 106,
        node_id: 'PRR_pending',
        event: 'reviewed',
        state: 'pending',
        submitted_at: '2026-01-05T08:21:00Z',
        user: { login: 'rev-two', avatar_url: '' }
      },
      {
        id: 107,
        node_id: 'HRFP_107',
        event: 'head_ref_force_pushed',
        created_at: '2026-01-05T08:30:00Z',
        actor: { login: 'alice', avatar_url: 'https://avatars.example.com/alice' },
        commit_id: 'a1b2c3d4'
      },
      {
        id: 108,
        node_id: 'CTD_108',
        event: 'convert_to_draft',
        created_at: '2026-01-05T08:35:00Z',
        actor: { login: 'alice', avatar_url: 'https://avatars.example.com/alice' }
      },
      {
        id: 109,
        node_id: 'RFR_109',
        event: 'ready_for_review',
        created_at: '2026-01-05T08:40:00Z',
        actor: { login: 'alice', avatar_url: 'https://avatars.example.com/alice' }
      },
      {
        id: 110,
        node_id: 'ME_110',
        event: 'merged',
        created_at: '2026-01-05T09:05:00Z',
        actor: { login: 'alice', avatar_url: 'https://avatars.example.com/alice' },
        commit_id: '99887766'
      },
      {
        id: 111,
        event: 'subscribed',
        created_at: '2026-01-05T09:06:00Z',
        actor: { login: 'alice', avatar_url: '' }
      }
    ]

    const mapped = rawEvents.map(mapRestTimelineEvent).filter((item) => item !== null)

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
  })
})
