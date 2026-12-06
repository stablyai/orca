import type { MobileAgentHistoryScope } from './agent-history-scope-paths'

export function shouldShowMobileCurrentWorktreeBadge(scope: MobileAgentHistoryScope): boolean {
  // Only Project/All/Bookmarks mix sibling worktrees; Workspace already means current worktree.
  return scope !== 'workspace'
}
