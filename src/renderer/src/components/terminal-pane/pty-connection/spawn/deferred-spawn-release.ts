import * as hosts from '../../../../../../shared/execution-host/execution-host'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { isWebTerminalSurfaceTabId } from '../../../../../../shared/workspace-layout/terminal-surface-id'
import { awaitsWorktreeDeleteRetry } from '@/lib/workspace/activation/initial-surface/automatic-default-surface'
import { isLaunchSessionPane } from '@/lib/workspace/persistence/launch-session-panes'
import { useAppStore } from '@/store/index'
import * as wakes from '@/lib/agent-session/resume/sleeping-agent-wake-requests'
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
  const entry = session.getSleepingRecordForPane(useAppStore.getState())
  const clear = (): void => {
    if (session.requestedPaneWake === request) {
      session.requestedPaneWake = null
    }
  }
  const host = session.executionHostId
  const request = entry && wakes.retainSleepingAgentWake(entry.record, entry.paneKey, host, clear)
  if (!entry || !request) {
    releaseDeferredCwdFence(session)
    return null
  }
  session.requestedPaneWake = request
  try {
    const id = await wake()
    const retry = !id && !session.deferredSpawn && request.current()
    if (retry) {
      wakes.requestPaneWake(retry, entry.paneKey, host)
    }
    return id
  } finally {
    if (session.deferredSpawn?.request === request) {
      clear()
    } else {
      request.release()
    }
  }
}

export function takeRequestedPaneWake(session: ConnectPanePtySession, connect?: () => void) {
  const entry = session.getSleepingRecordForPane?.(useAppStore.getState())
  const request = entry && wakes.claimPaneWake(entry.record, session.executionHostId)
  if (!request) {
    return
  }
  const stopWaiting = (): void => {
    const index = session.waitTeardowns.indexOf(retry)
    if (index !== -1) {
      session.waitTeardowns.splice(index, 1)
    }
  }
  const retry = (): void => {
    stopWaiting()
    request.retry()
  }
  session.waitTeardowns.push(retry)
  return {
    retry,
    release() {
      stopWaiting()
      request.release()
    },
    resume() {
      if (session.disposed) {
        return
      }
      if (connect) {
        connect()
      } else if (wakes.takeSleepingAgentWakeRequest(entry.record, true, session.executionHostId)) {
        void runRequestedPaneWake(session, session.wakeHibernatedAgentPane)
      } else {
        void session.startFreshSpawn()
      }
    }
  }
}

/** A new tab, split or deliberate restart still opens a shell in the leftover. */
export function isAutomaticPaneRestore(session: ConnectPanePtySession, restoring?: boolean) {
  return (
    !session.deps.restartsPane &&
    !session.deps.freshSplit &&
    !session.userRestart &&
    !session.requestedPaneWake &&
    (restoring ??
      (isLaunchSessionPane(session.cacheKey) ||
        isWebTerminalSurfaceTabId(session.deps.tabId) ||
        !!session.deps.restoredPtyIdByLeafId?.[session.pane.leafId] ||
        session.getSleepingRecordForPane?.(useAppStore.getState())?.record.worktreeId ===
          session.deps.worktreeId))
  )
}

export function holdsDeletedWorkspaceRestore(
  session: ConnectPanePtySession,
  automatic = isAutomaticPaneRestore(session)
): boolean {
  return automatic && awaitsWorktreeDeleteRetry(session.deps.worktreeId, session.executionHostId)
}

// A server holds only checkouts on its own disk, not those on an SSH target.
export function hostGuardsAutomaticRestores(session: ConnectPanePtySession): boolean {
  if (hosts.parseExecutionHostId(session.executionHostId)?.kind === 'ssh') {
    return false
  }
  const environmentId =
    session.runtimeEnvironmentId ??
    runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), session.deps.worktreeId)
  return environmentId
    ? !!serverLayoutApplyRoute(environmentId, session.deps.worktreeId)?.guardsAutomaticRestores
    : session.executionHostId === hosts.LOCAL_EXECUTION_HOST_ID
}

export function paneTeardownStarted(session: ConnectPanePtySession): boolean {
  const deletions = useAppStore.getState().deleteStateByWorktreeId
  return hasWorktreeTeardownStarted(deletions, session.deps.worktreeId, session.executionHostId)
}

export function cancelObsoletePaneStart(
  session: ConnectPanePtySession,
  startup: PendingStartupCommand | null | undefined
): boolean {
  if (!startup?.resumeSource?.cancelled && !paneTeardownStarted(session)) {
    return false
  }
  session.userRestart = false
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
