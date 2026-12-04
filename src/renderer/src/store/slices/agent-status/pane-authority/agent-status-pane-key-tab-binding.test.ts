import { describe, expect, it } from 'vitest'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { findAgentPaneWorktreeId } from './agent-status-pane-key-tab-binding'

describe('findAgentPaneWorktreeId', () => {
  it('resolves worktreeId with first-match semantics and caches by tabsByWorktree identity', () => {
    const tabA = makeTab({ id: 'tab-a', worktreeId: 'wt-1' })
    const tabDup1 = makeTab({ id: 'tab-dup', worktreeId: 'wt-1' })
    const tabDup2 = makeTab({ id: 'tab-dup', worktreeId: 'wt-2' })
    const tabB = makeTab({ id: 'tab-b', worktreeId: 'wt-2' })

    const tabsByWorktree = {
      'wt-1': [tabA, tabDup1],
      'wt-2': [tabDup2, tabB]
    }

    expect(findAgentPaneWorktreeId({ tabsByWorktree }, 'tab-a:leaf-1')).toBe('wt-1')
    expect(findAgentPaneWorktreeId({ tabsByWorktree }, 'tab-b:leaf-1')).toBe('wt-2')
    expect(findAgentPaneWorktreeId({ tabsByWorktree }, 'tab-dup:leaf-1')).toBe('wt-1')
    expect(findAgentPaneWorktreeId({ tabsByWorktree }, 'tab-missing:leaf-1')).toBeNull()
    expect(findAgentPaneWorktreeId({ tabsByWorktree }, '')).toBeNull()

    // Replacement object re-indexes cleanly.
    const nextTabsByWorktree = {
      'wt-2': [tabB, makeTab({ id: 'tab-c', worktreeId: 'wt-2' })]
    }
    expect(
      findAgentPaneWorktreeId({ tabsByWorktree: nextTabsByWorktree }, 'tab-a:leaf-1')
    ).toBeNull()
    expect(findAgentPaneWorktreeId({ tabsByWorktree: nextTabsByWorktree }, 'tab-c:leaf-1')).toBe(
      'wt-2'
    )
  })
})
