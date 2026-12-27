import { useAppStore } from '@/store/index'
import { CONFIRMED_SHELL_MODE_RESET } from '../../../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'
import { isRemoteExecutionHostPtyId } from '../../../../../../shared/execution-host/remote-execution-host-pty-id'

export type PaneAgentShellLifecycleSession = PaneSessionBase &
  Pick<
    ConnectPanePtySession,
    | 'getSleepingRecordForPane'
    | 'hibernatedWakeTarget'
    | 'clearSleepingRecordProviderDuplicates'
    | 'clearStaleAgentTabTitleOnConfirmedShell'
    | 'writeInputModeGround'
    | 'visibleForegroundSamplePending'
    | 'visibleForegroundSampleSettled'
    | 'reconcileEndedProcessIfPaneQuiet'
    | 'settleDeferredCommandFinishedStatusDrop'
  >

/** Shell foreground and agent process lifetime are separate observations. */
export function settlePaneShellForeground(
  session: PaneAgentShellLifecycleSession,
  reason: 'visible-pty' | 'command-finished' | 'process-exit'
): void {
  const state = useAppStore.getState()
  const ptyId = session.transport.getPtyId()
  const sleepingRecord = session.getSleepingRecordForPane(state)
  const wake = session.hibernatedWakeTarget
  const isHibernationWakeRecord =
    (ptyId && state.suppressedPtyExitIds[ptyId]) ||
    (wake && wake.record === sleepingRecord?.record && (ptyId === null || wake.ptyId === ptyId))
  const isRemotePty = Boolean(ptyId && isRemoteExecutionHostPtyId(ptyId))
  // Main proves a local agent's exit (shell alone, no stopped job) before retiring its record; a
  // remote host has no such proof yet, so its returning shell retires the record as before.
  if (sleepingRecord && !isHibernationWakeRecord && isRemotePty) {
    session.clearSleepingRecordProviderDuplicates(state, sleepingRecord)
  }
  session.clearStaleAgentTabTitleOnConfirmedShell()
  session.writeInputModeGround(CONFIRMED_SHELL_MODE_RESET)
  if (!isHibernationWakeRecord) {
    // Only confirmed exit or a remote shell (no local exit probe) clears here; local shell foreground can be a suspended job.
    if (reason === 'process-exit' || isRemotePty) {
      session.deps.setCacheTimerStartedAt(session.cacheKey, null)
    }
    session.deps.onAgentExitedRef.current(session.pane.leafId)
  }
  if (reason === 'process-exit') {
    session.visibleForegroundSamplePending = false
    session.visibleForegroundSampleSettled = false
  }
  if (reason === 'visible-pty' || reason === 'process-exit') {
    state.clearAgentLaunchConfig(session.cacheKey)
    if (ptyId && !isRemotePty && !isHibernationWakeRecord) {
      // Quiet wake launches can exit without ever posting a hook row or command mark.
      session.reconcileEndedProcessIfPaneQuiet(
        state.agentStatusByPaneKey.get(session.cacheKey)?.acceptedStatusSeq
      )
    }
  } else {
    session.settleDeferredCommandFinishedStatusDrop({ confirmedShell: true })
  }
}
