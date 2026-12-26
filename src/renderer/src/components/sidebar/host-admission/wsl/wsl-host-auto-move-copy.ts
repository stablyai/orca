/**
 * Whether the Add WSL distro dialog may say the distro's projects move on their own: only when an
 * automatic start would really follow the Add. Stage 2 must be on, the user opted in, and the
 * distro must never have answered the move prompt (Not now or Don't ask again).
 */
import type { WslMoveOrchestratorRecord } from '../../../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveOrchestratorAnswerOf } from '../../../../../../shared/wsl-move/wsl-move-orchestrator-answer'

/** Mirrors main: the Add takes back a Remove's or a release's decline, never an answer. */
function freeAfterAdd(record: WslMoveOrchestratorRecord | undefined): boolean {
  if (!record) {
    return true
  }
  if (wslMoveOrchestratorAnswerOf(record)) {
    return false
  }
  const { state } = record
  if (state.kind === 'parked') {
    return state.reason === 'declined' && state.cause !== 'not-asked'
  }
  return state.kind !== 'distro-gone' && state.kind !== 'distro-replaced'
}

export function wslAddHostSaysAutoMove(input: {
  autoMovesBridgeProjects: boolean
  /** The WSL hosts setting on and new work accepted (renderer side of `wslHostsOptedIn`). */
  optedIn: boolean
  /** Main read the saved choices; before that a decline may simply be unread. */
  choicesLoaded: boolean
  record: WslMoveOrchestratorRecord | undefined
}): boolean {
  return (
    input.autoMovesBridgeProjects &&
    input.optedIn &&
    input.choicesLoaded &&
    freeAfterAdd(input.record)
  )
}
