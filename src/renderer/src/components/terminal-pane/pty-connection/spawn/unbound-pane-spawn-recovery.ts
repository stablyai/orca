import { useAppStore } from '@/store/index'
import { locateTerminalTab } from '@/store/terminals/ownership/terminal-tab-location'
import { admitTerminalRecoveryRemount } from '@/store/terminals/pty/terminal-tab-recovery-ledger'
import { warnTerminalLifecycleAnomaly } from '@/lib/terminal/layout/terminal-lifecycle-diagnostics'
import { requestTerminalPaneRecovery } from '../../render-health/recovery/terminal-pane-recovery'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'
import { wslDistroStoppedHoldStore } from '../../session-restore/wsl-distro/wsl-distro-stopped-hold-state'
import { paneResumeRecord } from '../startup/pane-resume-record'
import type { PendingStartupCommand } from '../startup/fresh-spawn-types'
import { isWslLoginCheckTimeout } from '../../errors/terminal-error-display'
import { unboundSpawnOutcome } from '../../../../../../shared/workspace-layout/closed-pane-spawn-refusal'

const UNBOUND_START = 'spawn-left-pane-unbound'

type UnboundPaneSpawnRecoverySession = PaneSessionBase &
  Pick<
    ConnectPanePtySession,
    | 'deferredSpawn'
    | 'paneStartup'
    | 'settlePaneAttachAttempt'
    | 'terminalRecoveryGeneration'
    | 'terminalRecoveryInstance'
  >

/** Owner refusals retry and closed-pane refusals wait for main's frame; recover other unbound successful connects by remount: no handler or visibility reconcile can rebind them while main ACKs buffered bytes. Respect transport-owned retries so recovery cannot race them. */
export function settleSpawnThatLeftPaneUnbound(
  session: UnboundPaneSpawnRecoverySession,
  refusal: { ownerRefused: boolean; paneClosed: boolean },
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
  if (session.transport.retryTimedOutStart && isLonePane(session) && !remountsAgain(session)) {
    return
  }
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
  void requestTerminalPaneRecovery({
    tabId: session.deps.tabId,
    ptyId: null,
    reason: UNBOUND_START,
    terminalRecoveryGeneration: session.terminalRecoveryGeneration,
    terminalRecoveryInstanceId: session.terminalRecoveryInstance.id
  })
}

/** False once only the card's Retry may remount: asking past the cap would schedule one without a click. */
function remountsAgain({ deps }: UnboundPaneSpawnRecoverySession): boolean {
  const tab = locateTerminalTab(useAppStore.getState().tabsByWorktree, deps.tabId)?.tab
  const admission = admitTerminalRecoveryRemount(tab, {
    reason: UNBOUND_START,
    trigger: 'automatic',
    now: Date.now()
  })
  return (
    admission.admitted ||
    (admission.declinedBy !== 'settled-failure' && admission.declinedBy !== 'window-cap')
  )
}

/** The login check runs before the spawn, so nothing started: a click may start the pane again. */
export function armStartRetry(
  session: UnboundPaneSpawnRecoverySession &
    Pick<ConnectPanePtySession, 'runtimeEnvironmentId' | 'getSleepingRecordForPane'>,
  message: string,
  startup?: PendingStartupCommand | null
): void {
  const state = useAppStore.getState()
  if (
    !isWslLoginCheckTimeout(message) ||
    session.runtimeEnvironmentId ||
    // A saved conversation may be open in another pane by the time of the click.
    paneResumeRecord(session, startup) ||
    session.paneStartup?.telemetry?.request_kind === 'resume' ||
    session.getSleepingRecordForPane(state) ||
    // The tab's queued command is another pane's; a remount would run it here once that pane closed.
    (!session.paneStartup && state.pendingStartupByTabId[session.deps.tabId])
  ) {
    return
  }
  session.transport.retryTimedOutStart = async () =>
    !session.disposed &&
    isLonePane(session) &&
    // No instance id: with one, a user request must come from the capped-recovery banner.
    requestTerminalPaneRecovery({
      tabId: session.deps.tabId,
      ptyId: null,
      reason: UNBOUND_START,
      trigger: 'user',
      terminalRecoveryGeneration: session.terminalRecoveryGeneration
    })
}

/** A remount rebuilds the whole tab, which would disturb a sibling split. */
function isLonePane(session: UnboundPaneSpawnRecoverySession): boolean {
  return session.deps.paneTransportsRef.current.size === 1
}
