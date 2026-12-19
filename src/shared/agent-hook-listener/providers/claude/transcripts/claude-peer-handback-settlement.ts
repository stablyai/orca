import type { AgentHookEventPayload } from '../../../listener-event'
import type { HookListenerState } from '../../../listener-state'
import { mainAgentIdleSince } from '../../../main-agent-turn-state'
import { settleClaudeTaskNotification } from '../background-tasks/claude-owed-task-notifications'
import { buildClaudeCachedLeadStatusPayload } from '../lifecycle/claude-lifecycle-events'
import { claudeRowHasUnlistedLiveWork } from '../lifecycle/claude-pane-hold-evidence'

export type ClaudePeerHandbackSettlement = {
  settledOwed: boolean
  leadIdle: boolean
}

/** Settle owed background agent notifications delivered via Claude Code 2.1.350+ peer hand-back. */
export function settleClaudePeerHandbacks(
  state: HookListenerState,
  paneKey: string,
  observedAt: number,
  handedBackAt: Map<string, number>
): ClaudePeerHandbackSettlement {
  const tasks = state.claudeLaunchedBackgroundTasksByPaneKey.get(paneKey)
  const idleSince = mainAgentIdleSince(state.claudeLeadStateByPaneKey.get(paneKey))
  let settledOwed = false
  for (const [id, at] of handedBackAt) {
    const task = tasks?.get(id)
    if (!tasks || !task) {
      if (at < observedAt) {
        handedBackAt.delete(id)
      }
      continue
    }
    if (task.kind !== 'agent' || task.settled === true) {
      handedBackAt.delete(id)
      continue
    }
    if (task.launchUnconfirmed === true) {
      continue
    }
    if (task.startedAt !== undefined && at < task.startedAt) {
      handedBackAt.delete(id)
      continue
    }
    // Wait until the lead opens or finishes its answer turn so the pane does not flicker done early.
    if (idleSince !== undefined && idleSince < at) {
      continue
    }
    const wasOwed = task.notificationOwedAt !== undefined
    settleClaudeTaskNotification(tasks, id)
    handedBackAt.delete(id)
    settledOwed = settledOwed || wasOwed
  }
  return { settledOwed, leadIdle: idleSince !== undefined }
}

/** Restate cached lead status after peer hand-back settles an owed notification on an idle lead. */
export function buildClaudeHandbackRestatement(
  state: HookListenerState,
  paneKey: string,
  anchor: AgentHookEventPayload,
  handback: ClaudePeerHandbackSettlement
): AgentHookEventPayload | null {
  if (!handback.settledOwed || !handback.leadIdle) {
    return null
  }
  const payload = buildClaudeCachedLeadStatusPayload(state, undefined, paneKey, {})
  if (!payload) {
    return null
  }
  return {
    ...anchor,
    payload,
    hasExplicitPrompt: undefined,
    hookEventName: undefined,
    toolAgentId: undefined,
    claudeRunningNonAgentTask: claudeRowHasUnlistedLiveWork(state, paneKey)
  }
}
