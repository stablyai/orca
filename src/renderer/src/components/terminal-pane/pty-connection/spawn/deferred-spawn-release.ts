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
import type { PaneSessionBase, PaneStartGate } from '../pane-session-field-groups'

export function releaseDeferredCwdFence(session: PaneSessionBase): void {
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
  session: PaneStartRetrySession,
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
  let retry = false
  try {
    const id = await wake()
    retry = !id && !session.deferredSpawn
    return id
  } finally {
    if (session.deferredSpawn?.request === request) {
      clear()
    } else {
      request.release(retry ? 'retry' : undefined)
    }
  }
}

export type PaneStartRetrySession = PaneSessionBase &
  PaneStartGate &
  Pick<ConnectPanePtySession, 'deferredSpawn' | 'wakeHibernatedAgentPane' | 'startFreshSpawn'>

export function paneStartRetry(
  session: PaneStartRetrySession,
  start: () => Promise<string | null>
) {
  const restart = session.userRestart
  const record = session.requestedPaneWake?.current()
  return async () => {
    if (record && session.getSleepingRecordForPane(useAppStore.getState())?.record !== record) {
      return false
    }
    if (record && wakes.hasTargetedWake(record)) {
      const taken = wakes.takeSleepingAgentWakeRequest(record, true, session.executionHostId)
      return !!taken && (await runRequestedPaneWake(session, start)) !== null
    }
    session.userRestart = restart
    return (await start()) !== null
  }
}

export function takeRequestedPaneWake(session: PaneStartRetrySession, connect?: () => void) {
  const entry = session.getSleepingRecordForPane?.(useAppStore.getState())
  const request = entry && wakes.claimPaneWake(entry.record, session.executionHostId)
  if (!request) {
    return
  }
  const finish = (settle: () => void): void => {
    const index = session.waitTeardowns.indexOf(retry)
    if (index !== -1) {
      session.waitTeardowns.splice(index, 1)
    }
    settle()
  }
  const retry = () => finish(request.retry)
  session.waitTeardowns.push(retry)
  return {
    retry,
    release: () => finish(request.release),
    resume() {
      if (session.disposed) {
        return
      }
      if (connect) {
        return connect()
      }
      const wake = session.wakeHibernatedAgentPane
      if (wake && wakes.takeSleepingAgentWakeRequest(entry.record, true, session.executionHostId)) {
        void runRequestedPaneWake(session, wake)
      } else {
        void session.startFreshSpawn()
      }
    }
  }
}

/** A new tab, split or deliberate restart still opens a shell in the leftover. */
export function isAutomaticPaneRestore(
  session: PaneSessionBase & PaneStartGate,
  restoring?: boolean
) {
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
  session: PaneSessionBase & PaneStartGate,
  automatic = isAutomaticPaneRestore(session)
): boolean {
  return automatic && awaitsWorktreeDeleteRetry(session.deps.worktreeId, session.executionHostId)
}

// A server holds only checkouts on its own disk, not those on an SSH target.
export function hostGuardsAutomaticRestores(
  session: Pick<ConnectPanePtySession, 'executionHostId' | 'runtimeEnvironmentId' | 'deps'>
): boolean {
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

export function paneTeardownStarted(
  session: Pick<ConnectPanePtySession, 'deps' | 'executionHostId'>
): boolean {
  const deletions = useAppStore.getState().deleteStateByWorktreeId
  return hasWorktreeTeardownStarted(deletions, session.deps.worktreeId, session.executionHostId)
}

export function cancelPaneStartIfNeeded(
  session: PaneSessionBase & PaneStartGate,
  startup: Pick<PendingStartupCommand, 'resumeSource'> | null | undefined,
  phase: 'attach' | 'spawn' = 'spawn'
): boolean {
  if (startup?.resumeSource?.cancelled || paneTeardownStarted(session)) {
    session.userRestart = false
  } else if (phase === 'spawn' && holdsDeletedWorkspaceRestore(session)) {
    showPaneTerminalEnded(session)
  } else {
    return false
  }
  releaseDeferredCwdFence(session)
  return true
}
