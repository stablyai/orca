import type { RuntimeWorktreeTerminalSleepResult } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { WorktreeTerminalSleepOptions } from './worktree-terminal-sleep-key'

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
