import { describe, expect, it } from 'vitest'
import { shouldSubscribeGitStatusFileWatchRefresh } from './git-status-file-watch-refresh'

const base = {
  enabled: true,
  ownerScoped: false,
  activeWorktreeId: 'W1',
  worktreePath: '/repo',
  activeRepoSupportsGit: true,
  connectionReady: true,
  huge: false,
  rightSidebarOpen: true,
  shownTab: 'explorer' as const,
  rightSidebarExplorerView: 'search' as const,
  openFiles: []
}

describe('shouldSubscribeGitStatusFileWatchRefresh', () => {
  it('keeps an owner-scoped section subscribed while the sidebar shows a Files search', () => {
    expect(shouldSubscribeGitStatusFileWatchRefresh({ ...base, ownerScoped: true })).toBe(true)
    expect(shouldSubscribeGitStatusFileWatchRefresh(base)).toBe(false)
    expect(shouldSubscribeGitStatusFileWatchRefresh({ ...base, shownTab: 'source-control' })).toBe(
      true
    )
  })
})
