import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { isWebTerminalSurfaceTabId } from '../../../../../../shared/workspace-layout/terminal-surface-id'
import { awaitsWorktreeDeleteRetry } from '@/lib/workspace/activation/initial-surface/automatic-default-surface'
import { isLaunchSessionPane } from '@/lib/workspace/persistence/launch-session-panes'
import { useAppStore } from '@/store/index'
import {
  requestSleepingAgentWakeOnMount,
  takeSleepingAgentWakeRequest
} from '@/lib/agent-session/resume/sleeping-agent-wake-requests'
import { getWorktreeDeleteStateKey } from '@/store/slices/worktrees/teardown/worktree-delete-state'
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

// Visibility can consume the same hibernation record as a phone wake. Only the request bypasses deletion.
export async function runRequestedPaneWake(
  session: ConnectPanePtySession,
  wake: () => Promise<string | null>
): Promise<string | null> {
  const request = { record: session.getSleepingRecordForPane(useAppStore.getState())?.record }
  session.requestedPaneWake = request
  try {
    return await wake()
  } finally {
    if (session.requestedPaneWake === request) {
      session.requestedPaneWake = null
    }
  }
}

// Before connect, main may hand a requested sleeping start back to the window.
export function takeRequestedPaneWake(
  session: ConnectPanePtySession,
  connect?: () => void
): (() => void) | undefined {
  const entry = session.getSleepingRecordForPane?.(useAppStore.getState())
  if (!entry || !takeSleepingAgentWakeRequest(entry.record, true)) {
    return
  }
  return () => {
    if (session.disposed) {
      return
    }
    const current =
      session.getSleepingRecordForPane(useAppStore.getState())?.record === entry.record
    if (connect) {
      if (current) {
        requestSleepingAgentWakeOnMount(
          session.deps.worktreeId,
          [session.deps.tabId],
          entry.paneKey
        )
      }
      connect()
    } else if (current) {
      void runRequestedPaneWake(session, session.wakeHibernatedAgentPane)
    } else {
      void session.startFreshSpawn()
    }
  }
}

// A refusal may retry only the same sleeping agent, before a subsequent deletion attempt.
export function retainPaneWake(session: ConnectPanePtySession, requested: () => void) {
  const state = useAppStore.getState()
  const record = session.getSleepingRecordForPane(state)?.record
  const { worktreeId } = session.deps
  const host = session.executionHostId
  const key = getWorktreeDeleteStateKey(state, worktreeId, host)
  const deletion = state.deleteStateByWorktreeId[key]
  const held = holdsDeletedWorkspaceRestore(session)
  return () => {
    const current = useAppStore.getState()
    return record &&
      session.getSleepingRecordForPane(current)?.record === record &&
      !deletion?.isDeleting &&
      current.deleteStateByWorktreeId[key] === deletion &&
      !current.getKnownWorktreeById(worktreeId, host)?.removing &&
      (held || !holdsDeletedWorkspaceRestore(session))
      ? requested
      : undefined
  }
}

/** A new tab, split or deliberate restart still opens a shell in the leftover. */
export function isAutomaticPaneRestore(session: ConnectPanePtySession): boolean {
  return (
    !session.deps.restartsPane &&
    !session.deps.freshSplit &&
    !session.userRestart &&
    !session.requestedPaneWake &&
    (isLaunchSessionPane(session.cacheKey) || isWebTerminalSurfaceTabId(session.deps.tabId))
  )
}

export function holdsDeletedWorkspaceRestore(session: ConnectPanePtySession): boolean {
  return (
    isAutomaticPaneRestore(session) &&
    awaitsWorktreeDeleteRetry(session.deps.worktreeId, session.executionHostId)
  )
}

// A server holds only checkouts on its own disk, not those on an SSH target.
export function hostGuardsAutomaticRestores(session: ConnectPanePtySession): boolean {
  if (parseExecutionHostId(session.executionHostId)?.kind === 'ssh') {
    return false
  }
  const environmentId =
    session.runtimeEnvironmentId ??
    runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), session.deps.worktreeId)
  return environmentId
    ? !!serverLayoutApplyRoute(environmentId, session.deps.worktreeId)?.guardsAutomaticRestores
    : session.executionHostId === LOCAL_EXECUTION_HOST_ID
}

export function cancelObsoletePaneStart(
  session: ConnectPanePtySession,
  startup: PendingStartupCommand | null | undefined
): boolean {
  const deleting = useAppStore.getState().deleteStateByWorktreeId?.[session.deps.worktreeId]
  if (!startup?.resumeSource?.cancelled && !hasWorktreeTeardownStarted(deleting)) {
    return false
  }
  releaseDeferredCwdFence(session)
  return true
}

export function cancelFreshSpawnIfNeeded(
  session: ConnectPanePtySession,
  startup: PendingStartupCommand | null | undefined
): boolean {
  if (cancelObsoletePaneStart(session, startup)) {
    return true
  }
  if (!holdsDeletedWorkspaceRestore(session)) {
    return false
  }
  showPaneTerminalEnded(session)
  releaseDeferredCwdFence(session)
  return true
}
