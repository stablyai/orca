import type { ParsedAgentStatusPayload } from '../../../../agent-status/contracts/agent-status-types'
import type { HookListenerState } from '../../../listener-state'
import { resolvePrompt } from '../../../prompt-fields'
import { readClaudeBackgroundAgentTasks } from '../background-tasks/claude-background-task-inventory'
import { trackClaudeTaskNotificationDelivery } from '../background-tasks/claude-task-notification-delivery'
import { readClaudeTaskNotification } from '../background-tasks/claude-task-notification-text'
import { readString } from '../../../tool-input-preview'
import { heldTurnCountsAsFinished } from '../../../../agent-status/lifecycle/agent-lead-status-fold'
import { buildClaudeCachedLeadStatusPayload } from './claude-lifecycle-events'
import { releaseClaudeUnclassifiedTurnEnd } from './claude-held-turn-end'
import { claudePaneHasRunningChildWork, resolveClaudePaneStatus } from './claude-pane-hold-evidence'
import { CLAUDE_LATE_PROMPT_SUBMIT_EVENT, isCurrentClaudeTurn } from './claude-prompt-turn-order'

/** Settles the late prompt's task notification and, for the pane's current turn, its label, wakeup flag and held completion. */
export function settleLateClaudePromptSubmit(
  state: HookListenerState,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>
): ParsedAgentStatusPayload | null {
  const isTaskWakeup = trackClaudeTaskNotificationDelivery(
    state,
    paneKey,
    'UserPromptSubmit',
    hookPayload,
    readClaudeBackgroundAgentTasks(hookPayload)
  )
  const lead = state.claudeLeadStateByPaneKey.get(paneKey)
  // A cleared pane or an older turn's prompt must not relabel what the pane shows now.
  if (!lead || !isCurrentClaudeTurn(state, paneKey, hookPayload)) {
    return null
  }
  const own = lead.waitingAgentId !== undefined ? lead.stateBeforeWait : lead
  if (isTaskWakeup && own && own.state !== 'done') {
    own.taskWakeupTurn = true
  }
  // A task's notification is the agent waking itself, even one repeated after its task record settled.
  const fromTask =
    isTaskWakeup || readClaudeTaskNotification(readString(hookPayload, 'prompt') ?? '') !== null
  // A person's prompt in the turn makes it theirs, whatever started it, on the record a wait restores too.
  const joinedWakeup = !fromTask && own?.turnOrigin === 'task-wakeup'
  if (own) {
    own.turnOrigin = fromTask && own.turnOrigin !== 'person' ? 'task-wakeup' : 'person'
    lead.turnOrigin = own.turnOrigin
  }
  // A wakeup the person joins while running work keeps its end from showing: follow the same held-turn policy as Stop.
  if (
    joinedWakeup &&
    own?.state === 'done' &&
    own.outcome !== 'cancellation' &&
    (lead.turnCompletedAt ?? -Infinity) < own.stateStartedAt
  ) {
    const resolved = resolveClaudePaneStatus(state, paneKey, own)
    if (
      heldTurnCountsAsFinished(resolved, own.outcome, false) &&
      claudePaneHasRunningChildWork(state, paneKey)
    ) {
      lead.turnCompletedAt = own.stateStartedAt
      // A child's wait shows no stamp; the record its answer restores carries it.
      own.turnCompletedAt = own.stateStartedAt
    } else if (resolved.stateName === 'working') {
      lead.untoldEnd = true
    }
  }
  // A wakeup's own end is no one's news; a person's turn that Stop already ended earns the completion it held.
  if (own?.turnOrigin === 'task-wakeup') {
    lead.untoldEnd = undefined
    lead.unclassifiedTurnCompletedAt = undefined
    // Including the end a child's wait set aside, which the wait's answer would restore.
    own.unclassifiedTurnCompletedAt = undefined
  } else {
    releaseClaudeUnclassifiedTurnEnd(state, paneKey, lead)
  }
  if (lead.state === 'done' && resolveClaudePaneStatus(state, paneKey, lead).stateName === 'done') {
    lead.untoldEnd = undefined
  }
  resolvePrompt(state, paneKey, promptText)
  return buildClaudeCachedLeadStatusPayload(
    state,
    CLAUDE_LATE_PROMPT_SUBMIT_EVENT,
    paneKey,
    hookPayload
  )
}
