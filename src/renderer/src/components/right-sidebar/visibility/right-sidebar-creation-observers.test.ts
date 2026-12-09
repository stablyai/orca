import { beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { makePendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeRepo } from '../../worktree-jump/worktree-jump-palette-test-fixtures'
import { selectEditorExternalWatchTargets } from '../../editor/external-changes/watching/editor-external-watch-targets'
import { pluginPanelNotShownReason } from '../../plugins/view/plugin-view-shown'
import { rightSidebarShowsPullRequestData } from './right-sidebar-visibility'

const PRIOR = 'repo-1::/repos/repo-1/feature'
const PLUGIN_TAB = 'plugin:test/panel'

function pending(
  patch: Partial<AppState['pendingWorktreeCreations'][string]> = {}
): AppState['pendingWorktreeCreations'] {
  return { c1: makePendingWorktreeCreation(patch) }
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  // An ordinary git worktree, its panel open on Explorer Files, before any creation.
  useAppStore.setState({
    activeView: 'terminal',
    repos: [makeRepo()],
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: PRIOR, repoId: 'repo-1', path: '/repos/repo-1/feature' })]
    },
    activeWorktreeId: PRIOR,
    rightSidebarOpen: true,
    rightSidebarTab: 'explorer',
    rightSidebarEffectiveTab: 'explorer',
    rightSidebarExplorerView: 'files'
  })
})

function startCreation(patch?: Parameters<typeof pending>[0]): void {
  useAppStore.setState({ activePendingCreationId: 'c1', pendingWorktreeCreations: pending(patch) })
}

function sidebarWatchesPrior(): boolean {
  return selectEditorExternalWatchTargets(useAppStore.getState()).targets.some(
    (target) => target.worktreeId === PRIOR
  )
}

describe('the prior workspace behind the creation placeholder', () => {
  it('drops the sidebar file watch while creating and brings it back after', () => {
    expect(sidebarWatchesPrior()).toBe(true)
    startCreation()
    expect(sidebarWatchesPrior()).toBe(false)
    useAppStore.setState({ activePendingCreationId: null, pendingWorktreeCreations: {} })
    expect(sidebarWatchesPrior()).toBe(true)
  })

  it('keeps the watch snapshot across creation progress ticks', () => {
    startCreation()
    const first = selectEditorExternalWatchTargets(useAppStore.getState())
    useAppStore.setState({ pendingWorktreeCreations: pending({ phase: 'fetching' }) })
    expect(selectEditorExternalWatchTargets(useAppStore.getState())).toBe(first)
  })

  it('does not count the prior workspace PR as shown in the sidebar while creating', () => {
    useAppStore.setState({ rightSidebarTab: 'checks' })
    expect(rightSidebarShowsPullRequestData(useAppStore.getState())).toBe(true)
    startCreation()
    expect(rightSidebarShowsPullRequestData(useAppStore.getState())).toBe(false)
    startCreation({ status: 'error', loaderVisible: false })
    expect(rightSidebarShowsPullRequestData(useAppStore.getState())).toBe(false)
  })

  it('reports a stored plugin tab as not shown while creating', () => {
    useAppStore.setState({ rightSidebarTab: PLUGIN_TAB })
    expect(pluginPanelNotShownReason(useAppStore.getState(), PLUGIN_TAB)).toBeNull()
    startCreation()
    expect(pluginPanelNotShownReason(useAppStore.getState(), PLUGIN_TAB)).toBe(
      'Orca is creating a workspace'
    )
  })
})
