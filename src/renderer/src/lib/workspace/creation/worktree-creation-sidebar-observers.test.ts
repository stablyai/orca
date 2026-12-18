import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { selectEditorExternalWatchTargets } from '@/components/editor/external-changes/watching/editor-external-watch-targets'
import { selectRightSidebarPanelsShown } from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import { shouldSubscribeGitStatusFileWatchRefresh } from '@/components/right-sidebar/source-control/sync/git-status-file-watch-refresh'
import { hasInteractiveActiveGitStatusConsumer } from '@/app-shell/platform/passive-macos-app-data-access'
import { makeVisiblePendingWorktreeCreation } from './pending-worktree-creation.test-fixture'

const initial = useAppStore.getState()
afterEach(() => useAppStore.setState(initial, true))

const WORKTREE = makeWorktree({ id: 'R1::wt', repoId: 'R1', path: '/src/wt' })

/** What the retained workspace's sidebar asks for: its file watch, and git status refreshed for it. */
function sidebarObservers(): { watched: string[]; gitInteractive: boolean; gitWatch: boolean } {
  const state = useAppStore.getState()
  const sidebar = {
    activeWorktreeId: state.activeWorktreeId,
    worktreePath: WORKTREE.path,
    rightSidebarOpen: selectRightSidebarPanelsShown(state),
    rightSidebarExplorerView: state.rightSidebarExplorerView,
    openFiles: state.openFiles
  }
  const shownTab = state.rightSidebarEffectiveTab ?? state.rightSidebarTab
  return {
    watched: selectEditorExternalWatchTargets(state).targets.map((target) => target.worktreePath),
    gitInteractive: hasInteractiveActiveGitStatusConsumer({
      ...sidebar,
      rightSidebarTab: shownTab
    }),
    gitWatch: shouldSubscribeGitStatusFileWatchRefresh({
      ...sidebar,
      shownTab,
      enabled: true,
      ownerScoped: false,
      activeRepoSupportsGit: true,
      connectionReady: true,
      huge: false
    })
  }
}

const IDLE = { watched: [], gitInteractive: false, gitWatch: false }
const WATCHED = { watched: [WORKTREE.path], gitInteractive: true, gitWatch: true }

function showSidebar(published: 'bot-activity' | 'explorer'): void {
  useAppStore.setState({
    repos: [{ id: 'R1', path: '/src', displayName: 'R1', badgeColor: '#000', addedAt: 0 }],
    worktreesByRepo: { R1: [WORKTREE] },
    activeWorktreeId: WORKTREE.id,
    activeView: 'terminal',
    rightSidebarOpen: true,
    rightSidebarTab: 'explorer',
    rightSidebarExplorerView: 'files',
    rightSidebarEffectiveTab: published
  })
}

function setCreationShown(shown: boolean): void {
  useAppStore.setState({
    pendingWorktreeCreations: { c1: makeVisiblePendingWorktreeCreation('c1') },
    activePendingCreationId: shown ? 'c1' : null
  })
}

it('starts nothing when creation opens and closes over a tab other than the stored Explorer', () => {
  // A bot page leads with its own tab over the stored Explorer.
  showSidebar('bot-activity')
  expect(sidebarObservers()).toEqual(IDLE)
  setCreationShown(true)
  expect(sidebarObservers()).toEqual(IDLE)
  setCreationShown(false)
  expect(sidebarObservers()).toEqual(IDLE)
})

it('keeps a watched Explorer through creation and its cancel', () => {
  showSidebar('explorer')
  const before = selectEditorExternalWatchTargets(useAppStore.getState())
  expect(sidebarObservers()).toEqual(WATCHED)
  setCreationShown(true)
  expect(sidebarObservers()).toEqual(WATCHED)
  setCreationShown(false)
  expect(selectEditorExternalWatchTargets(useAppStore.getState())).toBe(before)
})

it('does not fall back to the stored tab for a sidebar mounted during creation', () => {
  showSidebar('explorer')
  setCreationShown(true)
  useAppStore.setState({ rightSidebarEffectiveTab: null })
  expect(sidebarObservers()).toEqual(IDLE)
  setCreationShown(false)
  expect(sidebarObservers()).toEqual(WATCHED)
})
