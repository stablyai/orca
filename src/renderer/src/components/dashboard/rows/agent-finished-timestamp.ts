import { agentEntryCompletionAt } from '#shared/agent-status/lifecycle/agent-completion-time'
import {
  agentTurnEndedOnPurpose,
  agentVerdictDisplayMark
} from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import { nativeChatHookTurnStartedAt } from '#shared/native-chat/transcript/turns/native-chat-terminal-turn'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'

/** Share completion age across sidebar and dashboard, including stopped/failed main turns and host-settled child rows. */
export function lastEnteredDoneAt(
  agent: Pick<DashboardAgentRow, 'rowSource' | 'state' | 'entry' | 'childRow'>
): number | null {
  // Why: a subagent has no turns; it ended when its host settled it, if it has.
  if (agent.rowSource === 'subagent') {
    return agent.childRow?.settledAt ?? null
  }
  const entry = agent.entry
  // Share Smart Sort’s completion clock; session-boundary idle must use the real completion it displaced.
  const completedAt = agentEntryCompletionAt(entry)
  if (completedAt !== null) {
    return completedAt
  }
  // Why: display is looser than ranking — a stopped turn still shows when it ended.
  if (entry.state === 'done' && agentTurnEndedOnPurpose(entry) && entry.sessionBoundary !== true) {
    return entry.stateStartedAt
  }
  // Why: a failed main agent reads failed while its subagents run, so it shows when it failed.
  if (entry.state !== 'done' && entry.mainAgent && agentVerdictDisplayMark(entry) === 'failed') {
    return entry.mainAgent.stateStartedAt
  }
  for (let i = (entry.stateHistory?.length ?? 0) - 1; i >= 0; i--) {
    if (entry.stateHistory[i].state === 'done') {
      return entry.stateHistory[i].startedAt
    }
  }
  return null
}

/** The one age a row shows: a working row reads the chat's own turn clock, one waiting on you counts the wait, everything else from when it finished, else started. */
export function agentRowTimeAt(
  agent: Pick<DashboardAgentRow, 'rowSource' | 'state' | 'entry' | 'childRow' | 'startedAt'>
): number | null {
  const { entry } = agent
  // Why entry.state: a quiet live row decays to idle, but the last finish in its history is still an earlier turn's.
  if (
    agent.rowSource !== 'subagent' &&
    entry.state !== 'done' &&
    agentVerdictDisplayMark(entry) !== 'failed'
  ) {
    const liveAt =
      entry.state === 'working' ? nativeChatHookTurnStartedAt(entry) : entry.stateStartedAt
    if (liveAt) {
      return liveAt
    }
  }
  const doneAt = lastEnteredDoneAt(agent)
  if (doneAt !== null) {
    return doneAt
  }
  const startedAt = agent.startedAt > 0 ? agent.startedAt : entry.stateStartedAt
  return startedAt > 0 ? startedAt : null
}
