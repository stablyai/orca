import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import path from 'node:path'
import { vi } from 'vitest'
import type { Worktree } from '../../../../../shared/worktree/types'
import { useAppStore } from '@/store/index'

export function makeCreatedAgentWorktree(): Worktree {
  const workspacePath = path.join(path.sep, 'workspace', 'feature')
  return {
    id: `repo-1::${workspacePath}`,
    repoId: 'repo-1',
    path: workspacePath,
    head: 'abc123',
    branch: 'refs/heads/feature',
    isBare: false,
    isMainWorktree: false,
    displayName: 'feature',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdWithAgent: 'codex'
  }
}

type StoreState = ReturnType<typeof useAppStore.getState>

/** The empty-workspace store shape both seeds start from; each layers its own tabs/actions on top. */
function baseSeedState(worktree: Worktree, worktrees: Worktree[]): Partial<StoreState> {
  return {
    repos: [
      {
        id: worktree.repoId,
        path: path.join(path.sep, 'workspace', 'repo'),
        displayName: 'repo',
        badgeColor: '#000000',
        addedAt: 0
      }
    ],
    worktreesByRepo: { [worktree.repoId]: worktrees },
    activeRepoId: worktree.repoId,
    activeView: 'terminal',
    tabsByWorktree: {},
    unifiedTabsByWorktree: {},
    groupsByWorktree: {},
    layoutByWorktree: {},
    activeGroupIdByWorktree: {},
    openFiles: [],
    browserTabsByWorktree: {},
    activeFileIdByWorktree: {},
    activeBrowserTabIdByWorktree: {},
    activeTabTypeByWorktree: {},
    activeTabIdByWorktree: {},
    tabBarOrderByWorktree: {},
    pendingStartupByTabId: {},
    settings: {
      ...getDefaultSettings(''),
      agentCmdOverrides: {}
    },
    refreshGitHubForWorktreeIfStale: vi.fn()
  }
}

/** Seeds a `createdWithAgent` worktree with zero renderable tabs — the state that used to
 *  trigger the removed creation-agent relaunch. */
export function seedEmptyActivatableWorktree(
  worktree: Worktree,
  options: { extraWorktrees?: Worktree[] } = {}
): { revealWorktreeInSidebar: ReturnType<typeof vi.fn> } {
  const revealWorktreeInSidebar = vi.fn()

  useAppStore.setState({
    ...baseSeedState(worktree, [...(options.extraWorktrees ?? []), worktree]),
    markWorktreeVisited: vi.fn(),
    recordWorktreeVisit: vi.fn(),
    revealWorktreeInSidebar
  })

  // Assert renderableTabCount premise: orphan/reconnectable PTYs count too, so fixture drift could make relaunch regressions pass blind.
  const { renderableTabCount } = useAppStore.getState().reconcileWorktreeTabModel(worktree.id)
  if (renderableTabCount !== 0) {
    throw new Error(
      `seedEmptyActivatableWorktree: expected 0 renderable tabs, got ${renderableTabCount}`
    )
  }

  return { revealWorktreeInSidebar }
}
