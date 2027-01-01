import {
  TERMINAL_HISTORY_NOT_WRITTEN,
  type WorkspaceSleepOutcome
} from '#shared/workspace/lifecycle/workspace-sleep'
import type { WslMoveTerminalStopCause } from '#shared/wsl-move/wsl-move-terminal-stop-cause'
import { DUPLICATE_FOLDER_ID_MESSAGE_START } from '../../../runtime/workspaces/catalog/workspace-selector-candidates'

function causeOf(failure: string): WslMoveTerminalStopCause {
  if (failure.startsWith(DUPLICATE_FOLDER_ID_MESSAGE_START)) {
    return 'workspace_ambiguous'
  }
  switch (failure) {
    case 'terminal_worktree_sleep_failed':
      return 'stop_failed'
    case 'terminal_worktree_sleep_still_live':
      return 'still_listed'
    case TERMINAL_HISTORY_NOT_WRITTEN:
      return 'history_not_written'
    case 'terminal_liveness_unavailable':
      return 'list_unavailable'
    case 'selector_ambiguous':
      return 'workspace_ambiguous'
    case 'worktree_execution_host_unresolved':
      return 'host_unresolved'
    case 'workspace_sleep_turn_timeout':
      return 'turn_timeout'
    default:
      return 'other'
  }
}

/** `terminalsToCloseIn`: the workspaces whose open terminals the user may be told to close. */
export function wslMoveTerminalStop(
  stopFailures: readonly Pick<WorkspaceSleepOutcome, 'worktreeId' | 'failure'>[]
): { terminalStopCause: WslMoveTerminalStopCause; terminalsToCloseIn?: string[] } {
  const stops = stopFailures.map(({ worktreeId, failure }) => ({
    worktreeId,
    cause: causeOf(failure ?? '')
  }))
  const causes = new Set(stops.map(({ cause }) => cause))
  const [cause = 'other'] = causes
  const closable = stops.filter((stop) => ['stop_failed', 'still_listed'].includes(stop.cause))
  return {
    terminalStopCause: causes.size > 1 ? 'mixed' : cause,
    // Closing a terminal whose output could not be saved would lose that output.
    ...(closable.length > 0 && !causes.has('history_not_written')
      ? { terminalsToCloseIn: closable.map(({ worktreeId }) => worktreeId) }
      : {})
  }
}
