import { useAppStore } from '@/store/index'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { isWslShellName } from '../../../../../shared/shell/launch/local-windows-terminal-runtime'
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
  const wslDistro = resolvePaneWslDistro(state, worktree.id, worktree.path)
  if (wslDistro) {
    return { runtime: 'wsl', wslDistro }
  }
  // Why: a folder with no project runtime can start a WSL shell from a Windows path; its distro is unknown here.
  const shell = state.tabsByWorktree[tab.worktreeId]?.find((entry) => entry.id === tabId)
  return isWslShellName(shell?.shellOverride) ? null : { runtime: 'host' }
}
