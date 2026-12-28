import { describe, expect, it } from 'vitest'
import { isInactiveWorkspace, workspaceActivityAt } from './simple-workspace-fold'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'

const row = {
  lastActivityAt: 0,
  lastOutputAt: null,
  createdAt: 1_000,
  isActive: false,
  isPinned: false,
  unread: false,
  liveTerminalCount: 0
} as unknown as Worktree

describe('workspace activity', () => {
  it('falls through a zero activity stamp to the creation time', () => {
    expect(workspaceActivityAt(row)).toBe(1_000)
  })

  it('folds a quiet folder workspace whose host stamped activity as zero', () => {
    const now = 1_000 + 49 * 60 * 60 * 1000
    expect(isInactiveWorkspace(row, {} as never, now)).toBe(true)
  })
})
