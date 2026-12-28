import { describe, expect, it } from 'vitest'
import { sortActivityAt } from './workspace-list-ordering'

const worktree = {
  lastActivityAt: 0,
  createdAt: 1_000,
  workspaceKind: 'worktree'
} as never

describe('workspace list recency', () => {
  it('falls back to the creation time when a worktree has a zero activity stamp', () => {
    expect(sortActivityAt(worktree)).toBe(1_000)
  })

  it('keeps a real activity stamp even when creation is older', () => {
    expect(sortActivityAt({ ...worktree, lastActivityAt: 5_000 } as never)).toBe(5_000)
  })
})
