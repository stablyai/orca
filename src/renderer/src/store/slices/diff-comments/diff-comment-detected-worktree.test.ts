import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { host, note, OWNER, updateMeta, WT } from './diff-comment-host.test-fixture'

vi.mock('sonner', () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }
}))

const REPO = 'repo-1'

function createDetectedWorktreeStore(notes: DiffComment[]) {
  host.notes = notes
  const repo: Repo = {
    id: REPO,
    path: '/work/repo',
    displayName: 'repo',
    badgeColor: '#000',
    addedAt: 0,
    executionHostId: 'local'
  }
  const detectedWorktree: Worktree = {
    id: WT,
    repoId: REPO,
    path: '/work/sample',
    head: 'abc',
    branch: 'refs/heads/sample',
    isBare: false,
    isMainWorktree: false,
    displayName: 'sample',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    hostId: 'local',
    diffComments: notes
  }
  const store = createTestStore()
  store.setState({
    repos: [repo],
    worktreesByRepo: {},
    detectedWorktreesByRepo: {
      [REPO]: { worktrees: [detectedWorktree], updatedAt: 0 }
    }
  })
  return store
}

describe('diff comments on worktrees only present in detectedWorktreesByRepo', () => {
  beforeEach(() => {
    updateMeta.mockClear()
    host.dropNextAck = false
    host.gate = null
  })

  it('adds, updates, and deletes diff comments on a detected-only worktree', async () => {
    const store = createDetectedWorktreeStore([])

    const created = await store.getState().addDiffComment(OWNER, {
      worktreeId: WT,
      filePath: 'sample.ts',
      lineNumber: 12,
      body: 'Detected worktree comment',
      side: 'modified'
    })

    expect(created).not.toBeNull()
    expect(
      store
        .getState()
        .getDiffComments(WT)
        .map((c) => c.body)
    ).toEqual(['Detected worktree comment'])
    expect(host.notes.map((c) => c.body)).toEqual(['Detected worktree comment'])

    const updated = await store.getState().updateDiffComment(OWNER, created!.id, 'Updated body')
    expect(updated).toBe(true)
    expect(
      store
        .getState()
        .getDiffComments(WT)
        .map((c) => c.body)
    ).toEqual(['Updated body'])

    await store.getState().deleteDiffComment(OWNER, created!.id)
    expect(store.getState().getDiffComments(WT)).toEqual([])
    expect(host.notes).toEqual([])
  })

  it('rolls back optimistic diff comment changes on a detected-only worktree when persistence fails', async () => {
    const store = createDetectedWorktreeStore([note('a', 'Initial')])

    host.dropNextAck = true
    const ok = await store.getState().updateDiffComment(OWNER, 'a', 'Failed edit')

    expect(ok).toBe(false)
    expect(
      store
        .getState()
        .getDiffComments(WT)
        .map((c) => c.body)
    ).toEqual(['Initial'])
  })
})
