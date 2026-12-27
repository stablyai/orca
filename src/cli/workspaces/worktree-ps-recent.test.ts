import { describe, expect, it } from 'vitest'
import type {
  RuntimeWorktreePsResult,
  RuntimeWorktreePsSummary
} from '#shared/worktree/catalog/runtime-worktree-contracts'
import { recentWorktreePs } from './worktree-ps-recent'

const row = (lastActivityAt: number, lastOutputAt: number): RuntimeWorktreePsSummary => ({
  worktreeId: 'worktree-1',
  repoId: 'repo-1',
  repo: 'repo',
  path: '/repo',
  branch: 'main',
  isArchived: false,
  isMainWorktree: false,
  hasHostSidebarActivity: true,
  parentWorktreeId: null,
  childWorktreeIds: [],
  displayName: 'repo',
  workspaceStatus: 'active',
  sortOrder: 0,
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  linkedGitLabMR: null,
  linkedGitLabIssue: null,
  comment: '',
  isPinned: false,
  isActive: true,
  unread: false,
  liveTerminalCount: 1,
  hasAttachedPty: true,
  lastActivityAt,
  lastOutputAt,
  preview: 'output',
  status: 'active',
  agents: []
})

describe('recentWorktreePs', () => {
  it('keeps a workspace whose terminal output is newer than its workspace activity', () => {
    const result: RuntimeWorktreePsResult = {
      worktrees: [row(1_000, 9_000)],
      totalCount: 1,
      truncated: false
    }

    expect(recentWorktreePs(result, 5_000, undefined).worktrees).toHaveLength(1)
  })
})
