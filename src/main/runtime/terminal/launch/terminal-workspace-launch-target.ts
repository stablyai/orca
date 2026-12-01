import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { Worktree } from '../../../../shared/worktree/types'

export type ResolvedTerminalWorkspaceLaunchTarget = {
  scope: TerminalWorkspaceLaunchScope
  managedWorktree: ResolvedWorktree | null
}

export type TerminalWorkspaceLaunchOptions = {
  wslUserAct?: boolean
  readOnly?: boolean
  passiveCodexRestore?: boolean
  restoreTabId?: string
}

// Why: folder and floating workspaces have no worktree row, so no parent, children or lineage.
export function withoutWorktreeLineage(worktree: Worktree): ResolvedWorktree {
  return {
    ...worktree,
    parentWorktreeId: null,
    childWorktreeIds: [],
    lineage: null,
    git: {
      path: worktree.path,
      head: worktree.head,
      branch: worktree.branch,
      isBare: worktree.isBare,
      isMainWorktree: worktree.isMainWorktree
    }
  }
}
