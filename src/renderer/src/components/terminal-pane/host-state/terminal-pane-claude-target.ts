import { useAppStore } from '@/store/index'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { resolvePaneWslDistro } from './terminal-pane-wsl-distro'

export type PaneClaudeTarget = { runtime: 'host' } | { runtime: 'wsl'; wslDistro: string }

/** The runtime a pane's shell runs in; null when its tab or workspace is unknown. */
export function paneClaudeTarget(tabId: string): PaneClaudeTarget | null {
  const state = useAppStore.getState()
  const tab = Object.values(state.unifiedTabsByWorktree)
    .flat()
    .find((candidate) => candidate.contentType === 'terminal' && candidate.entityId === tabId)
  if (!tab) {
    return null
  }
  if (tab.worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    return { runtime: 'host' }
  }
  // Why not allWorktrees(): it omits folder workspaces, whose id can repeat across hosts.
  const worktree = state.getKnownWorktreeById(tab.worktreeId, tab.executionHostId)
  if (!worktree) {
    return null
  }
  // Runtime resolution takes a folder's host from the active workspace, which may not be this pane's.
  const scoped =
    parseWorkspaceKey(worktree.id)?.type === 'folder'
      ? {
          ...state,
          activeWorktreeId: worktree.id,
          activeWorkspaceExecutionHostId: tab.executionHostId ?? null
        }
      : state
  const wslDistro = resolvePaneWslDistro(scoped, worktree.id, worktree.path)
  return wslDistro ? { runtime: 'wsl', wslDistro } : { runtime: 'host' }
}
