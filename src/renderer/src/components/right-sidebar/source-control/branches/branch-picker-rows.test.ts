import { describe, expect, it } from 'vitest'
import { LOCAL_BRANCH_WINDOW, branchPickerRows, indexLocalBranchRows } from './branch-picker-rows'
import type { RuntimeGitLocalBranches } from '../../../../../../shared/worktree/catalog/runtime-worktree-contracts'

describe('branch-picker-rows', () => {
  it('filters out branches checked out in other worktrees while keeping the current branch', () => {
    const local: RuntimeGitLocalBranches = {
      current: 'main',
      branches: ['main', 'feat/busy', 'feat/free', 'feat/other-busy'],
      worktreePaths: {
        main: '/repo',
        'feat/busy': '/repo-wt-1',
        'feat/other-busy': '/repo-wt-2'
      },
      committedAt: {
        main: 100,
        'feat/busy': 300,
        'feat/free': 200,
        'feat/other-busy': 250
      }
    }

    const rows = indexLocalBranchRows(local, '/repo')
    expect(rows.map((row) => [row.label, Boolean(row.current)])).toEqual([
      ['main', true],
      ['feat/free', false]
    ])
  })

  it('returns an empty list when detached and every local branch is checked out elsewhere', () => {
    const local: RuntimeGitLocalBranches = {
      current: null,
      branches: ['main', 'feat/busy-a', 'feat/busy-b'],
      worktreePaths: {
        main: '/repo-main',
        'feat/busy-a': '/repo-a',
        'feat/busy-b': '/repo-b'
      }
    }

    const localRows = indexLocalBranchRows(local, '/repo-detached')
    expect(localRows).toEqual([])
    expect(branchPickerRows(localRows, new Set(local.branches), null, '')).toEqual([])
  })

  it('does not offer creating a branch or showing its remote twin when the query matches a busy local branch', () => {
    const local: RuntimeGitLocalBranches = {
      current: 'main',
      branches: ['main', 'feat/busy'],
      worktreePaths: {
        main: '/repo',
        'feat/busy': '/repo-busy'
      }
    }

    const localRows = indexLocalBranchRows(local, '/repo')
    const rows = branchPickerRows(
      localRows,
      new Set(local.branches),
      {
        refs: ['refs/remotes/origin/feat/busy', 'refs/remotes/origin/feat/remote-only'],
        refDetails: [
          { refName: 'refs/remotes/origin/feat/busy', localBranchName: 'feat/busy' },
          { refName: 'refs/remotes/origin/feat/remote-only', localBranchName: 'feat/remote-only' }
        ],
        truncated: false
      },
      'feat/busy'
    )

    expect(rows.map((row) => [row.target.kind, row.label])).toEqual([
      ['local', 'main'],
      ['remote', 'origin/feat/remote-only']
    ])
  })

  it('fills the local branch window from available branches when 30+ branches are busy', () => {
    const busy = Array.from({ length: 35 }, (_, i) => `busy-${i}`)
    const free = Array.from({ length: 20 }, (_, i) => `free-${i}`)
    const worktreePaths: Record<string, string> = { main: '/repo' }
    for (const name of busy) {
      worktreePaths[name] = `/worktrees/${name}`
    }
    const local: RuntimeGitLocalBranches = {
      current: 'main',
      branches: ['main', ...busy, ...free],
      worktreePaths
    }

    const localRows = indexLocalBranchRows(local, '/repo')
    const rows = branchPickerRows(localRows, new Set(local.branches), null, '')
    expect(rows).toHaveLength(1 + free.length)
    expect(rows.length).toBeLessThanOrEqual(LOCAL_BRANCH_WINDOW)
    expect(rows.some((row) => row.label.startsWith('busy-'))).toBe(false)
    expect(rows[0]?.label).toBe('main')
  })

  it('offers creating the branch names Git accepts', () => {
    const createTarget = (query: string) =>
      branchPickerRows([], new Set(), null, query).map((row) => [row.target.kind, row.label])

    expect(createTarget('feat space')).toEqual([])
    expect(createTarget('@')).toEqual([['new', '@']])
    expect(createTarget('feat　space')).toEqual([['new', 'feat　space']])
  })
})
