import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  runKillAllTerminalSurfaces,
  snapshotKillAllTerminalSurfaceIds,
  type KillAllTerminalSurfacesSummary
} from '@/components/shared/kill-all-terminal-surfaces'
import { waitForWorkspaceSessionReady } from '@/lib/workspace/activation/worktree-agent-activation-gate'
import { useAppStore } from '../../../store/index'

let stopAllInFlight = false

function showStopAllFailure(): void {
  toast.error(
    translate(
      'quitAndStopAllSessions.failed',
      "Couldn't stop every terminal session, so Quibo stayed open."
    )
  )
}

// Why stricter than a Settings warning: quitting past any of these would leave a tab or session
// that comes back, or keeps running, after Orca exits.
function stoppedEverySession(summary: KillAllTerminalSurfacesSummary): boolean {
  return (
    summary.daemon.status === 'fulfilled' &&
    summary.daemon.remainingCount === 0 &&
    !summary.daemon.listingIncomplete &&
    summary.failedCloseAttemptCount === 0 &&
    summary.exactKillRejectedCount === 0
  )
}

// Why Settings' Kill all sessions: it retires the tabs too, so nothing reopens or resumes them
// on next launch, and it sweeps every daemon generation.
export async function stopAllSessionsThenQuit(): Promise<void> {
  if (stopAllInFlight) {
    return
  }
  stopAllInFlight = true
  // Why: the ready gate and daemon polls can take tens of seconds after the user confirmed.
  const progressToastId = toast.loading(
    translate('quitAndStopAllSessions.stopping', 'Stopping terminal sessions, then quitting…')
  )
  try {
    // Why hydration too: closed tabs are only persisted once the session restore succeeded.
    const ready = await waitForWorkspaceSessionReady()
    const { hydrationSucceeded } = useAppStore.getState()
    if (!ready || !hydrationSucceeded) {
      console.warn('[quit-and-stop-all-sessions] Workspace session not ready:', {
        ready,
        hydrationSucceeded
      })
      showStopAllFailure()
      return
    }
    const summary = await runKillAllTerminalSurfaces(
      snapshotKillAllTerminalSurfaceIds(),
      undefined,
      { abortOnIncompleteInventory: true }
    )
    if (!stoppedEverySession(summary)) {
      showStopAllFailure()
      return
    }
    // Why re-read: Kill all covers only its snapshot, and a tab opened meanwhile would outlive the quit.
    const leftoverTabIds = snapshotKillAllTerminalSurfaceIds()
    if (leftoverTabIds.length > 0) {
      console.warn(
        '[quit-and-stop-all-sessions] Terminal tabs opened during Kill all:',
        leftoverTabIds
      )
      showStopAllFailure()
      return
    }
    if ((await window.api.ui.quitAfterStoppingAllSessions?.()) === false) {
      console.warn(
        '[quit-and-stop-all-sessions] Main still lists a terminal session after Kill all'
      )
      showStopAllFailure()
    }
  } catch (error) {
    console.error('[quit-and-stop-all-sessions] Stopping sessions failed:', error)
    showStopAllFailure()
  } finally {
    toast.dismiss(progressToastId)
    stopAllInFlight = false
  }
}
