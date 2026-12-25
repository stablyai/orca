import { useAppStore } from '@/store/index'
import { resolveLocalPaneShellTarget } from '@/lib/agent-session/accounts/local-pane-shell-target'
import { resolveWorktreeOperationRoute } from '@/lib/workspace/ownership/worktree-operation-route'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { resolveTerminalStartupCwd } from '../../../../../shared/shell/launch/terminal-startup-cwd'
import { resolvePaneProjectRuntime } from '../pty-connection/host-ownership/pane-project-runtime'
import { resolveTerminalPaneOwnerContext } from './terminal-pane-owner-context'

export type PaneClaudeTarget = { runtime: 'host' } | { runtime: 'wsl'; wslDistro: string }

/** The runtime a pane's shell runs in; null when unknown, non-local or an unnamed WSL distro. */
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
  // The workspace's own host, as the PTY spawn resolves it; never the focused server.
  const owner = resolveTerminalPaneOwnerContext(
    state,
    tab.worktreeId,
    tabId,
    resolveWorktreeOperationRoute(state, tab.worktreeId)
  )
  const { worktree } = owner
  if (!worktree || owner.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const target = resolveLocalPaneShellTarget({
    cwd: resolveTerminalStartupCwd(worktree.path, owner.tab?.startupCwd) ?? worktree.path,
    shellOverride: owner.tab?.shellOverride,
    settings: state.settings,
    resolveProjectRuntime: () => resolvePaneProjectRuntime(state, tab.worktreeId, owner)
  })
  if (target.runtime === 'host') {
    return target
  }
  // A WSL shell with no named distro runs an account we can't name here.
  return target.wslDistro ? { runtime: 'wsl', wslDistro: target.wslDistro } : null
}
