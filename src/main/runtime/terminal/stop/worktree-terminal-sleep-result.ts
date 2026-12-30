import type { RuntimeWorktreeTerminalSleepResult } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { WorktreeTerminalSleepOptions } from './worktree-terminal-sleep-key'
import { errorMessage } from '#shared/errors/error-message'
import { TERMINAL_HISTORY_NOT_WRITTEN } from '#shared/workspace/lifecycle/workspace-sleep'

/** A sleep that stopped nothing, leaving `livePtyIds` running. */
export function sleptNothing(
  livePtyIds: Iterable<string> = []
): RuntimeWorktreeTerminalSleepResult {
  return {
    stopped: 0,
    stoppedPtyIds: [],
    livePtyIds: [...livePtyIds].sort(),
    postStopVerified: true
  }
}

/** Whether a sleep may stop `livePtyIds`: no other terminal beside the sole one, and still wanted. */
export function sleepStillAllowed(
  livePtyIds: ReadonlySet<string>,
  { soleLivePtyId, stillWanted }: WorktreeTerminalSleepOptions
): boolean {
  const others = soleLivePtyId && [...livePtyIds].some((ptyId) => ptyId !== soleLivePtyId)
  return !others && stillWanted?.() !== false
}

const isUnsavedOutput = (stop: PromiseSettledResult<unknown>): boolean =>
  stop.status === 'rejected' && errorMessage(stop.reason).includes(TERMINAL_HISTORY_NOT_WRITTEN)

/** The stop that says why the workspace stayed open; a disk that refused output wins. -1 when all worked. */
export function findFailedStop(stops: PromiseSettledResult<{ stopped: boolean }>[]): number {
  const unsaved = stops.findIndex(isUnsavedOutput)
  return unsaved === -1
    ? stops.findIndex((stop) => stop.status === 'rejected' || !stop.value.stopped)
    : unsaved
}

/** Names a disk that refused the last output, so the person is told that and not to check the connection. */
export function sleepStopFailure(stop: PromiseSettledResult<unknown>): string {
  return isUnsavedOutput(stop) ? TERMINAL_HISTORY_NOT_WRITTEN : 'terminal_worktree_sleep_failed'
}
