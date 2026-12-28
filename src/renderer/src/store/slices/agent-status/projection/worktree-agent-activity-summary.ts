import type { AppState } from '@/store/types'
export type WorktreeAgentActivitySummary = {
  revision?: number
  hasPermission: boolean
  hasLiveWorking: boolean
  hasLiveMonitoring: boolean
  /** A fresh failed main agent, also while its subagents run; kept apart from clean done. */
  hasFailed: boolean
  /** Fresh interrupted completion, kept separate from clean done outcomes. */
  hasInterrupted: boolean
  /** A fresh end Orca cannot prove, likewise never a clean done. */
  hasUnconfirmed: boolean
  hasLiveDone: boolean
  /** At least one orchestration worker in this worktree settled as `completed` (`worker_done`). */
  hasCompletedWorker: boolean
  /** At least one orchestration worker in this worktree still has an unsettled dispatch. */
  hasUnsettledWorker: boolean
  /** At least one orchestration worker pane in this worktree reports `failed` or `circuit_broken`. */
  hasFailedWorker: boolean
  agentStatusPaneIdsByTabId: Record<string, ReadonlySet<string>>
  /** Stale rows suppress generated permission labels while preserving native title fallback. */
  stalePaneIdsByTabId: Record<string, ReadonlySet<string>>
}

export function selectWorktreeAgentActivitySummary(
  state: Pick<AppState, 'agentStatusByPaneKey'>,
  worktreeId: string
): WorktreeAgentActivitySummary {
  return state.agentStatusByPaneKey.projection.summary(worktreeId)
}
