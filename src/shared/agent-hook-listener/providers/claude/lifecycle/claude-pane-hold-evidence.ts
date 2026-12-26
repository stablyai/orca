import {
  foldAgentLeadStatus,
  type AgentLeadStatusResolution
} from '../../../../agent-status/lifecycle/agent-lead-status-fold'
import { agentChildWorkLivenessFromEvidence } from '../../../../agent-status/child-work/agent-status-child-work-liveness'
import type { AgentPassiveWaitReason } from '../../../../agent-status/contracts/agent-status-types'
import {
  claudeLiveOwedTaskNotificationKinds,
  claudeTasksAwaitAgents
} from '../background-tasks/claude-owed-task-notifications'
import {
  claudeRosterHasRuntimeWorkingSubagent,
  claudeRosterHasWorkingSubagent
} from './claude-subagent-roster'
import type { HookListenerState } from '../../../listener-state'
import { mainAgentIdleSince, type ClaudeLeadTurnState } from '../../../main-agent-turn-state'

/** Everything that can hold a pane whose main agent's own turn is over. */
type ClaudePaneHoldEvidence = {
  /** A sub-agent the roster tracks as working, or a shell waiting on worker agents. */
  runningAgent: boolean
  /** A running shell or a scheduled session cron. */
  runningNonAgent: boolean
  /** An ended sub-agent / shell whose notification Claude has not delivered yet. */
  owedAgent: boolean
  owedShell: boolean
}

/** Share hold evidence across fold/row flags/announcements; mainAgent may not yet be recorded for this event. */
export function claudePaneHoldEvidence(
  state: HookListenerState,
  paneKey: string,
  mainAgent: Pick<ClaudeLeadTurnState, 'state'> | undefined = state.claudeLeadStateByPaneKey.get(
    paneKey
  )
): ClaudePaneHoldEvidence {
  const launched = state.claudeLaunchedBackgroundTasksByPaneKey.get(paneKey)
  const owed = claudeLiveOwedTaskNotificationKinds(
    launched,
    mainAgent?.state === 'done',
    mainAgentIdleSince(state.claudeLeadStateByPaneKey.get(paneKey))
  )
  return {
    runningAgent:
      claudeRosterHasWorkingSubagent(state.claudeSubagentRosterByPaneKey.get(paneKey)) ||
      claudeTasksAwaitAgents(launched),
    runningNonAgent:
      state.claudeRunningNonAgentTasksByPaneKey.has(paneKey) ||
      state.claudeActiveSessionCronPaneKeys.has(paneKey),
    owedAgent: owed.agent,
    owedShell: owed.shell
  }
}

/** Restate unlisted live work so restarts/relays cannot settle a main agent still awaiting wakeup. */
export function claudeRowHasUnlistedLiveWork(state: HookListenerState, paneKey: string): boolean {
  const held = claudePaneHoldEvidence(state, paneKey)
  return held.runningNonAgent || held.owedAgent || held.owedShell
}

/** Only running work earns a held-turn completion announcement; owed notifications will wake the lead shortly. */
export function claudePaneHasRunningChildWork(state: HookListenerState, paneKey: string): boolean {
  const held = claudePaneHoldEvidence(state, paneKey)
  return held.runningAgent || held.runningNonAgent
}

export type ClaudePaneStatusResolution = AgentLeadStatusResolution & {
  claudeTaskWakeupPending?: 'notification' | 'finishing-turn'
  passiveWaitReason?: AgentPassiveWaitReason
}

export function resolveClaudePaneStatus(
  state: HookListenerState,
  paneKey: string,
  lead: Pick<
    ClaudeLeadTurnState,
    'state' | 'outcome' | 'taskWakeupTurn' | 'waitingAgentId' | 'stateBeforeWait'
  >
): ClaudePaneStatusResolution {
  // Tasks still owe main-agent notifications after ending; those wakeup turns keep the pane live.
  const held = claudePaneHoldEvidence(state, paneKey, lead)
  const own = lead.waitingAgentId !== undefined ? lead.stateBeforeWait : lead
  const resolved = foldAgentLeadStatus({
    leadState: lead.state,
    childWorkLiveness: agentChildWorkLivenessFromEvidence({
      // Child waits displace the lead record; the roster carries none.
      hasWaitingChildWork: false,
      hasLiveAgentWork: held.runningAgent || held.owedAgent,
      hasLiveNonAgentWork: held.runningNonAgent || held.owedShell
    })
  })
  let passiveWaitReason: AgentPassiveWaitReason | undefined
  if (
    resolved.stateName === 'working' &&
    lead.state === 'done' &&
    lead.outcome !== 'failure' &&
    lead.outcome !== 'cancellation'
  ) {
    if (
      held.owedAgent ||
      claudeRosterHasRuntimeWorkingSubagent(state.claudeSubagentRosterByPaneKey.get(paneKey)) ||
      claudeTasksAwaitAgents(state.claudeLaunchedBackgroundTasksByPaneKey.get(paneKey))
    ) {
      passiveWaitReason = 'subagent'
    } else {
      const waits = state.claudeRunningNonAgentTasksByPaneKey
        .get(paneKey)
        ?.flatMap(({ waitReason }) => waitReason ?? [])
      passiveWaitReason = waits?.includes('ci') ? 'ci' : waits?.[0]
      if (!passiveWaitReason && state.claudeActiveSessionCronPaneKeys.has(paneKey)) {
        passiveWaitReason = 'timer'
      }
      if (!passiveWaitReason && (held.runningNonAgent || held.owedShell)) {
        passiveWaitReason = 'background'
      }
    }
  }
  return {
    ...resolved,
    ...(passiveWaitReason ? { passiveWaitReason } : {}),
    ...(held.owedAgent || held.owedShell
      ? { claudeTaskWakeupPending: 'notification' as const }
      : own?.state !== 'done' && own?.taskWakeupTurn
        ? { claudeTaskWakeupPending: 'finishing-turn' as const }
        : {})
  }
}
