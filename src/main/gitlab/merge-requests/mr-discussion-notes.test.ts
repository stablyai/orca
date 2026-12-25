import { beforeEach, describe, expect, it, vi } from 'vitest'

const { fetchAllGitLabPagesMock } = vi.hoisted(() => ({ fetchAllGitLabPagesMock: vi.fn() }))

vi.mock('../requests/gitlab-paginated-list', () => ({
  fetchAllGitLabPages: fetchAllGitLabPagesMock
}))

import { fetchDiscussionComments } from './mr-discussion-notes'

const projectRef = { host: 'gitlab.com', path: 'group/project' }

function textPosition(fields: {
  old_path: string
  new_path: string
  old_line: number | null
  new_line: number | null
}) {
  return {
    base_sha: 'base',
    start_sha: 'start',
    head_sha: 'head',
    position_type: 'text',
    ...fields
  }
}

describe('fetchDiscussionComments', () => {
  beforeEach(() => {
    fetchAllGitLabPagesMock.mockReset()
  })

  it('places inline notes on removed lines by their old-file line', async () => {
    fetchAllGitLabPagesMock.mockResolvedValue([
      {
        id: 'removed',
        notes: [
          {
            id: 1,
            body: 'why remove this?',
            created_at: '2026-01-01T00:00:00Z',
            position: textPosition({
              old_path: 'a.ts',
              new_path: 'a.ts',
              old_line: 42,
              new_line: null
            })
          }
        ]
      },
      {
        id: 'added',
        notes: [
          {
            id: 2,
            body: 'nice',
            created_at: '2026-01-02T00:00:00Z',
            position: textPosition({ old_path: 'b.ts', new_path: 'b.ts', old_line: 3, new_line: 9 })
          }
        ]
      }
    ])

    const comments = await fetchDiscussionComments('/repo', projectRef, 'mr', 7, null, {}, false)

    expect(comments.map(({ id, path, line }) => ({ id, path, line }))).toEqual([
      { id: 1, path: 'a.ts', line: 42 },
      { id: 2, path: 'b.ts', line: 9 }
    ])
  })

  it('distinguishes a standalone MR comment from a thread with no replies', async () => {
    fetchAllGitLabPagesMock.mockResolvedValue([
      {
        id: 'single',
        individual_note: true,
        notes: [{ id: 1, body: 'Thanks!', resolvable: false }]
      },
      {
        id: 'thread',
        individual_note: false,
        notes: [{ id: 2, body: 'Please update the docs', resolvable: true, resolved: false }]
      }
    ])

    const comments = await fetchDiscussionComments('/repo', projectRef, 'mr', 7, null, {}, false)

    expect(comments.map(({ id, threadId, isResolved }) => ({ id, threadId, isResolved }))).toEqual([
      { id: 1, threadId: undefined, isResolved: undefined },
      { id: 2, threadId: 'thread', isResolved: false }
    ])
  })
})
