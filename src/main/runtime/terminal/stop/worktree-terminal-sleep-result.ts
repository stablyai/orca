import type { RuntimeWorktreeTerminalSleepResult } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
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

/** Names a disk that refused the last output, so the person is told that and not to check the connection. */
export function sleepStopFailure(stop: PromiseSettledResult<unknown>): string {
  return stop.status === 'rejected' &&
    errorMessage(stop.reason).includes(TERMINAL_HISTORY_NOT_WRITTEN)
    ? TERMINAL_HISTORY_NOT_WRITTEN
    : 'terminal_worktree_sleep_failed'
}
