/**
 * Whether the Add WSL distro dialog may say the distro's projects move on their own. Only when
 * Stage 2 is on, the user opted in, and main says the distro never answered no.
 */
import type { WslMoveOrchestratorRecord } from '../../../../../../shared/wsl-move/wsl-move-orchestrator-types'

export function wslAddHostSaysAutoMove(input: {
  autoMovesBridgeProjects: boolean
  /** The WSL hosts setting on and new work accepted (renderer side of `wslHostsOptedIn`). */
  optedIn: boolean
  /** Main read the saved choices; before that a decline may simply be unread. */
  choicesLoaded: boolean
  record: WslMoveOrchestratorRecord | undefined
}): boolean {
  if (
    !input.autoMovesBridgeProjects ||
    !input.optedIn ||
    !input.choicesLoaded ||
    input.record?.answer
  ) {
    return false
  }
  const kind = input.record?.state.kind
  // Parked (Not now, Don't ask again and the rest), gone, or offering a restore: nothing moves alone.
  return kind !== 'parked' && kind !== 'distro-gone' && kind !== 'restore-offered'
}
