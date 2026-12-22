import { awaitsWorktreeDeleteRetry } from '@/lib/workspace/activation/initial-surface/automatic-default-surface'
import { isLaunchSessionPane } from '@/lib/workspace/persistence/launch-session-panes'
import { useAppStore } from '@/store/index'
import { hasWorktreeTeardownStarted } from '@/store/slices/worktrees/teardown/worktree-delete-state-types'
import { showPaneTerminalEnded } from './main-pane-start-wait'
import type { PendingStartupCommand } from '../startup/fresh-spawn-types'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export function releaseDeferredCwdFence(session: ConnectPanePtySession): void {
  if (!session.transport.getPtyId()) {
    session.transport.abandonPreconnectInput?.()
    try {
      session.deps.onDeferredCwdSpawnFailed?.()
    } catch {
      // Cleanup must not turn a settled spawn into an unhandled rejection.
    }
  }
}

/** A new tab, split or deliberate restart still opens a shell in the leftover. */
export function holdsDeletedWorkspaceRestore(session: ConnectPanePtySession): boolean {
  return (
    !session.deps.restartsPane &&
    !session.userRestart &&
    isLaunchSessionPane(session.cacheKey) &&
    awaitsWorktreeDeleteRetry(session.deps.worktreeId, session.executionHostId)
  )
}

export function cancelFreshSpawnIfNeeded(
  session: ConnectPanePtySession,
  startup: PendingStartupCommand | null | undefined
): boolean {
  const deleting = useAppStore.getState().deleteStateByWorktreeId?.[session.deps.worktreeId]
  if (!startup?.resumeSource?.cancelled && !hasWorktreeTeardownStarted(deleting)) {
    if (!holdsDeletedWorkspaceRestore(session)) {
      return false
    }
    showPaneTerminalEnded(session)
  }
  releaseDeferredCwdFence(session)
  return true
}
