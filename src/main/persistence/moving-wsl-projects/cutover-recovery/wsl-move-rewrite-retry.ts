/**
 * Retries the desktop rewrite pass while a committed move still has steps left, such as automations
 * the host could not turn back on yet. A pass runs at startup and after each move; this covers the
 * host coming back later in the same run. Backs off, and stops once nothing is left.
 */
import { wslHostsServing } from '../../../wsl/host-lifecycle/wsl-host-gate'
import { listWslMoveCutovers } from './wsl-move-cutover-journal'
import { runWslMoveDesktopRewritePass } from '../desktop-state/wsl-move-desktop-rewrite'
import { pendingWslMoveDesktopRewriteStores } from '../desktop-state/wsl-move-desktop-rewrite-stores'
import {
  retryWslMoveHostAutomationsLeftOff,
  type WslMoveHostAutomationRetryHost
} from './wsl-move-undo-host-automations'

export const WSL_MOVE_REWRITE_RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000]

let timer: ReturnType<typeof setTimeout> | null = null
/** Hosts that connected while a timed pass runs, which may have asked them too early. */
let connectedDuringPass: Set<string> | null = null
let restoreHostAutomations: WslMoveHostAutomationRetryHost | null = null

/** How a retry turns back on host automations a refused undo left off (main wires the host). */
export function setWslMoveHostAutomationRestorer(host: WslMoveHostAutomationRetryHost): void {
  restoreHostAutomations = host
}

function hasUnfinishedMove(userDataPath: string, environmentId?: string): boolean {
  try {
    // Main-side steps only: renderer stores run on the window's next load, not on a timer.
    return listWslMoveCutovers(userDataPath).some(
      (cutover) =>
        (environmentId === undefined || cutover.destinationEnvironmentId === environmentId) &&
        ((cutover.phase === 'destination-committed' &&
          pendingWslMoveDesktopRewriteStores(cutover.rewrittenStores).some(
            (store) => store.side === 'main'
          )) ||
          (restoreHostAutomations !== null && (cutover.hostAutomationsLeftOff?.length ?? 0) > 0))
    )
  } catch {
    // Unreadable: the pass cannot advance anything either; startup tries again.
    return false
  }
}

async function retryUnfinishedMoves(userDataPath: string, environmentId?: string): Promise<void> {
  await runWslMoveDesktopRewritePass({ userDataPath, environmentId })
  if (restoreHostAutomations) {
    await retryWslMoveHostAutomationsLeftOff(userDataPath, restoreHostAutomations, environmentId)
  }
}

/** A host that just connected need not wait out the delay; the waiting retry keeps its place. */
export async function retryWslMoveRewriteOnHostReady(
  userDataPath: string,
  environmentId: string
): Promise<void> {
  if (connectedDuringPass) {
    connectedDuringPass.add(environmentId)
    return
  }
  // No retry waits: startup recovery still runs, or nothing is left.
  if (timer && wslHostsServing() && hasUnfinishedMove(userDataPath, environmentId)) {
    await retryUnfinishedMoves(userDataPath, environmentId)
  }
}

/** Idempotent: a retry already waiting keeps its place. No-op with the gate closed. */
export function scheduleWslMoveRewriteRetry(
  userDataPath: string,
  delaysMs: readonly number[] = WSL_MOVE_REWRITE_RETRY_DELAYS_MS,
  attempt = 0
): void {
  if (timer || !wslHostsServing() || !hasUnfinishedMove(userDataPath)) {
    return
  }
  const delay = delaysMs[Math.min(attempt, delaysMs.length - 1)] ?? 0
  timer = setTimeout(() => {
    timer = null
    const connected = new Set<string>()
    connectedDuringPass = connected
    void retryUnfinishedMoves(userDataPath)
      .catch(() => {})
      .then(async () => {
        connectedDuringPass = null
        scheduleWslMoveRewriteRetry(userDataPath, delaysMs, attempt + 1)
        for (const environmentId of connected) {
          await retryWslMoveRewriteOnHostReady(userDataPath, environmentId).catch(() => {})
        }
      })
  }, delay)
  timer.unref?.()
}
