import { describe, expect, it } from 'vitest'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { getWorkingTreeAbsentPaths } from './working-tree-absent-paths'

describe('getWorkingTreeAbsentPaths', () => {
  it('lists working-tree deletes, staged deletes and renamed-away paths', () => {
    const entries: GitStatusEntry[] = [
      // Staged edit whose working copy was then deleted (git status "MD").
      { path: 'page.html', status: 'modified', area: 'staged' },
      { path: 'page.html', status: 'deleted', area: 'unstaged' },
      { path: 'removed.md', status: 'deleted', area: 'staged' },
      { path: 'new.md', status: 'renamed', area: 'staged', oldPath: 'old.md' },
      { path: 'kept.ts', status: 'modified', area: 'unstaged' }
    ]
    expect([...getWorkingTreeAbsentPaths(entries)].sort()).toEqual([
      'old.md',
      'page.html',
      'removed.md'
    ])
  })

  it('keeps a path recreated in the working tree after a staged delete', () => {
    const entries: GitStatusEntry[] = [
      { path: 'index.html', status: 'deleted', area: 'staged' },
      { path: 'index.html', status: 'untracked', area: 'untracked' }
    ]
    expect(getWorkingTreeAbsentPaths(entries).size).toBe(0)
  })
})
