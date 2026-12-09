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

it('starts no sidebar watch or git refresh for the retained workspace while creation shows', () => {
  useAppStore.setState({
    repos: [{ id: 'R1', path: '/src', displayName: 'R1', badgeColor: '#000', addedAt: 0 }],
    worktreesByRepo: { R1: [WORKTREE] },
    activeWorktreeId: WORKTREE.id,
    activeView: 'terminal',
    rightSidebarOpen: true,
    rightSidebarTab: 'explorer',
    rightSidebarExplorerView: 'files',
    // A bot page leads with its own tab over the stored Explorer.
    rightSidebarEffectiveTab: 'bot-activity'
  })
  const idle = { watched: [], gitInteractive: false, gitWatch: false }
  expect(sidebarObservers()).toEqual(idle)

  // Creation's plain tab strip falls back to the stored Explorer above a placeholder.
  useAppStore.setState({
    pendingWorktreeCreations: { c1: makeVisiblePendingWorktreeCreation('c1') },
    activePendingCreationId: 'c1',
    rightSidebarEffectiveTab: 'explorer'
  })
  expect(sidebarObservers()).toEqual(idle)

  // Cancelled onto a shown Explorer: only the surface changed, and the watch must not stay cached off.
  useAppStore.setState({ activePendingCreationId: null })
  expect(sidebarObservers()).toEqual({
    watched: [WORKTREE.path],
    gitInteractive: true,
    gitWatch: true
  })
})
