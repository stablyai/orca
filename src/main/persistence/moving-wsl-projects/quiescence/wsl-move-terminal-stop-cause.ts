import { TERMINAL_HISTORY_NOT_WRITTEN } from '#shared/workspace/lifecycle/workspace-sleep'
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

/** The one cause behind these Sleep failures, or `mixed`. */
export function wslMoveTerminalStopCause(failures: readonly string[]): WslMoveTerminalStopCause {
  const causes = new Set(failures.map(causeOf))
  const [cause = 'other'] = causes
  return causes.size > 1 ? 'mixed' : cause
}
