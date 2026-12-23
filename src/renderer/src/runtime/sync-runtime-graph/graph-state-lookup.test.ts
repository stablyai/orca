import { describe, expect, it } from 'vitest'
import {
  findUniqueWorktreeTerminalTab,
  graphState,
  resetRuntimeGraphSyncForBackendRestart
} from './graph-state'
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

describe('resetRuntimeGraphSyncForBackendRestart', () => {
  it('clears cached incremental window views, mobile catalog, and session snapshots for full re-send', () => {
    const epochBefore = graphState.backendResetEpoch
    graphState.publishedWindowViews.set('wt-1', '{"activeGroupId":"g-1"}')
    graphState.windowViewSources = ['cached']
    graphState.publishedProjectSectionCatalog = {
      repos: [],
      projects: [],
      setups: [],
      projectOrderBy: 'recent'
    }
    graphState.publishedTerminalGroupGridSizesKey = '{"g-1":{"cols":80,"rows":24}}'
    graphState.publishedMobileSessionSnapshotByWorktree.set('wt-1', {
      worktree: 'wt-1',
      snapshotVersion: 1,
      publicationEpoch: 'gen-1',
      activeGroupId: null,
      activeTabId: null,
      activeTabType: null,
      tabs: []
    })

    resetRuntimeGraphSyncForBackendRestart()

    expect(graphState.backendResetEpoch).toBe(epochBefore + 1)
    expect(graphState.publishedWindowViews.size).toBe(0)
    expect(graphState.windowViewSources).toBeNull()
    expect(graphState.publishedProjectSectionCatalog).toBeNull()
    expect(graphState.publishedTerminalGroupGridSizesKey).toBe('')
    expect(graphState.publishedMobileSessionSnapshotByWorktree.size).toBe(0)
  })
})
