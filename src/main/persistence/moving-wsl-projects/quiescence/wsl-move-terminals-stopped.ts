import type { WorkspaceSleepOutcome } from '../../../../shared/workspace/lifecycle/workspace-sleep'
import { errorMessage } from '../../../../shared/errors/error-message'

export function wslMoveTerminalsStoppedIn(outcomes: readonly WorkspaceSleepOutcome[]): string[] {
  return outcomes.filter((outcome) => outcome.terminalsStopped).map((outcome) => outcome.worktreeId)
}

/** A pause that failed after Sleep had already ended terminals; the message is the cause's own. */
export class WslMovePauseCutShortError extends Error {
  constructor(
    cause: unknown,
    readonly terminalsStoppedIn: readonly string[]
  ) {
    super(errorMessage(cause), { cause })
    this.name = 'WslMovePauseCutShortError'
  }
}
