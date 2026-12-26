import type { AgentSessionBackgroundTask } from '#shared/agent-session/background-tasks/agent-session-background-task-wire'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { isAgentStatusHeldOpenByChildWork } from '#shared/agent-status/lifecycle/agent-lead-status-fold'

type Roster = readonly AgentChildWorkView[] | readonly AgentSessionBackgroundTask[]
// Live entries reuse immutable rosters across prompt and clock updates.
const activityByRoster = new WeakMap<Roster, number | 'unverifiable'>()

/** Count each live record's own work, including a command whose owner already settled. */
export function runningChatTasks(roster: Roster): number | 'unverifiable' {
  const cached = activityByRoster.get(roster)
  if (cached !== undefined) {
    return cached
  }
  let running = 0
  let lost = false
  for (const task of roster) {
    if ('membership' in task && task.membership !== 'live') {
      continue
    }
    // Older hosts publish live tasks without a state, as in legacyTaskDisplayState.
    const state = task.state
    if (state === 'working' || state === 'monitoring' || state === undefined) {
      running++
    }
    lost ||= state === 'unverifiable'
  }
  const activity = !running && lost ? 'unverifiable' : running
  activityByRoster.set(roster, activity)
  return activity
}

/** A child can hold a finished turn open without contributing a running count. */
export function chatWork(entry: AgentStatusEntry) {
  const held = isAgentStatusHeldOpenByChildWork(entry)
  if (!held && !entry.children?.length && !entry.legacyBackgroundActivity) {
    return undefined
  }
  if (chatPaneKeySessionId(entry.paneKey) === null) {
    return undefined
  }
  const activity =
    entry.subagentObservation === 'unverifiable'
      ? 'unverifiable'
      : entry.children
        ? runningChatTasks(entry.children)
        : entry.legacyBackgroundActivity
  const running = typeof activity === 'number' ? activity : 0
  return held || running ? { running, held, unavailable: activity === 'unverifiable' } : undefined
}
