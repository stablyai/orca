import { useAppStore } from '@/store/index'
import { warnTerminalLifecycleAnomaly } from '@/lib/terminal/layout/terminal-lifecycle-diagnostics'
import { requestTerminalPaneRecovery } from '../../render-health/recovery/terminal-pane-recovery'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'
import { wslDistroStoppedHoldStore } from '../../session-restore/wsl-distro/wsl-distro-stopped-hold-state'
import type { ColdRestoreAgentResumeStartup } from '../startup/fresh-spawn-types'
import type { PtyPaneStartup } from '../startup/pty-pane-startup'
import { findColdRestoreResumeSource } from '../startup/cold-restore-resume-startup'
import { isWslLoginCheckTimeout } from '../../errors/terminal-error-display'
import { isEphemeralSetupTerminalWorktreeId } from '../../../../../../shared/workspace-setup/ephemeral-setup-terminal-worktree-id'
import { unboundSpawnOutcome } from '../../../../../../shared/workspace-layout/closed-pane-spawn-refusal'

/** WSL's login check, which runs before the spawn, timed out on a start that a later click may repeat. */
export function isStartRetryable(
  session: PaneSessionBase &
    Pick<
      ConnectPanePtySession,
      'paneStartup' | 'runtimeEnvironmentId' | 'getSleepingRecordForPane'
    >,
  message: string,
  startup: PtyPaneStartup | ColdRestoreAgentResumeStartup
): boolean {
  const state = useAppStore.getState()
  const queued = state.pendingStartupByTabId[session.deps.tabId]
  return (
    isWslLoginCheckTimeout(message) &&
    !session.runtimeEnvironmentId &&
    // Setup terminals are not rebuilt by a remount.
    !isEphemeralSetupTerminalWorktreeId(session.deps.worktreeId) &&
    // A saved conversation may be open in another pane by the time of the click.
    session.paneStartup?.telemetry?.request_kind !== 'resume' &&
    !startup?.resumeProviderSession &&
    !findColdRestoreResumeSource(session, state) &&
    // A remount runs what the tab still queues, which may be a closed pane's.
    (queued === undefined || queued === startup)
  )
}

type UnboundPaneSpawnRecoverySession = PaneSessionBase &
  Pick<
    ConnectPanePtySession,
    | 'deferredSpawn'
    | 'transportStreamGeneration'
    | 'settlePaneAttachAttempt'
    | 'terminalRecoveryGeneration'
    | 'terminalRecoveryInstance'
  >

/** Owner refusals retry and closed-pane refusals wait for main's frame; recover other unbound successful connects by remount: no handler or visibility reconcile can rebind them while main ACKs buffered bytes. Respect transport-owned retries so recovery cannot race them. */
export function settleSpawnThatLeftPaneUnbound(
  session: UnboundPaneSpawnRecoverySession,
  refusal: { ownerRefused: boolean; paneClosed: boolean; retryable: boolean },
  armOwnerRetry: () => void
): void {
  const outcome = unboundSpawnOutcome({
    ...refusal,
    wslHeld: session.cacheKey in wslDistroStoppedHoldStore.getState().panes,
    deferred: Boolean(session.deferredSpawn)
  })
  if (outcome === 'wait') {
    return
  }
  if (outcome === 'owner-retry') {
    armOwnerRetry()
    session.settlePaneAttachAttempt('failed')
    return
  }
  session.settlePaneAttachAttempt('failed')
  if (session.transport.ownsRecovery?.() === true) {
    return
  }
  warnTerminalLifecycleAnomaly('fresh spawn left the pane unbound', {
    tabId: session.deps.tabId,
    worktreeId: session.deps.worktreeId,
    leafId: session.deps.restoredLeafId ?? session.pane.leafId,
    paneId: session.pane.id,
    ptyId: null
  })
  const stream = session.transportStreamGeneration
  void requestTerminalPaneRecovery({
    tabId: session.deps.tabId,
    ptyId: null,
    reason: 'spawn-left-pane-unbound',
    startRetryable: () => refusal.retryable && stream === session.transportStreamGeneration,
    terminalRecoveryGeneration: session.terminalRecoveryGeneration,
    terminalRecoveryInstanceId: session.terminalRecoveryInstance.id
  })
}
