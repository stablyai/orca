import { describe, expect, it } from 'vitest'
import { findUniqueWorktreeTerminalTab } from './graph-state'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'

function tab(id: string): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId: 'wt',
    title: id,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

describe('findUniqueWorktreeTerminalTab', () => {
  it('returns the matching tab directly and rejects duplicate tab ids in the same worktree', () => {
    const tabsByWorktree = {
      'wt-1': [tab('t-1'), tab('t-2')],
      'wt-dup': [tab('t-dup'), tab('t-dup'), tab('t-ok')]
    }
    expect(findUniqueWorktreeTerminalTab(tabsByWorktree, 'wt-1', 't-2')?.id).toBe('t-2')
    expect(findUniqueWorktreeTerminalTab(tabsByWorktree, 'wt-1', 'missing')).toBeUndefined()
    expect(findUniqueWorktreeTerminalTab(tabsByWorktree, 'wt-missing', 't-1')).toBeUndefined()
    expect(findUniqueWorktreeTerminalTab(tabsByWorktree, 'wt-dup', 't-dup')).toBeUndefined()
    expect(findUniqueWorktreeTerminalTab(tabsByWorktree, 'wt-dup', 't-ok')?.id).toBe('t-ok')
  })
})
