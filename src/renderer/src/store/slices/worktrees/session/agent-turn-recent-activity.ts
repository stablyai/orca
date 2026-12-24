import type { AppState } from '../../../types'
import {
  hookRowAgentPhase,
  hookRowTransition,
  nextAgentPhase
} from '../../../../../../shared/agent-status/lifecycle/agent-transitions'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import type { AgentStatusChange } from '../../agent-status/contracts/agent-status-contract'
import { tryRuntimeTargetForWorktreeOwner } from '../listing/worktree-owner-target'
import { noteWorktreeAgentActivity } from './worktree-agent-activity'

/** When this change started, finished or paused a turn, by the rule the host's sort stamps use. */
function agentTurnChangeAt({ previous, current }: AgentStatusChange): number | null {
  // A launch seed predates the agent's own report; its terminal's start already counted.
  if (!current || current.observation?.origin === 'launch') {
    return null
  }
  const from = previous ? hookRowAgentPhase(previous) : 'rest'
  const to = nextAgentPhase(from, hookRowAgentPhase(current))
  return hookRowTransition(from, to, current) ? current.stateStartedAt : null
}

/** Counts agent turns as Recent activity, the selected workspace's too. */
export function installAgentTurnRecentActivity(store: { getState: () => AppState }): void {
  // Switch point: the owning host stamps agent turns.
  if (ORCA_SIDEBAR_INPUTS_IS_MAIN) {
    return
  }
  store.getState().subscribeAgentStatusChanges((changes) => {
    for (const change of changes) {
      // Why the turn's own time: a row replayed after a reload is already counted.
      const at = agentTurnChangeAt(change)
      const worktreeId = change.current?.worktreeId
      if (at === null || !worktreeId) {
        continue
      }
      const state = store.getState()
      // A paired server's workspace is left to its own host, as terminal activity is.
      if (tryRuntimeTargetForWorktreeOwner(state, worktreeId)?.kind === 'local') {
        noteWorktreeAgentActivity(state, worktreeId, Math.min(at, Date.now()))
      }
    }
  })
}
