import { describe, expect, it } from 'vitest'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { getWorkingTreeAbsentPaths } from './working-tree-absent-paths'

describe('getWorkingTreeAbsentPaths', () => {
  it('lists a working-tree delete, including one after a staged edit', () => {
    const entries: GitStatusEntry[] = [
      // Staged edit whose working copy was then deleted (git status "MD").
      { path: 'page.html', status: 'modified', area: 'staged' },
      { path: 'page.html', status: 'deleted', area: 'unstaged' },
      { path: 'gone.md', status: 'deleted', area: 'unstaged' },
      { path: 'kept.ts', status: 'modified', area: 'unstaged' }
    ]
    expect([...getWorkingTreeAbsentPaths(entries)].sort()).toEqual(['gone.md', 'page.html'])
  })

  it('does not infer absence from a staged delete or a rename source', () => {
    // An ignored file kept on disk by `git rm --cached` shows only the staged delete.
    const entries: GitStatusEntry[] = [
      { path: 'ignored.html', status: 'deleted', area: 'staged' },
      { path: 'new.md', status: 'renamed', area: 'staged', oldPath: 'old.md' }
    ]
    expect(getWorkingTreeAbsentPaths(entries).size).toBe(0)
  })
})
