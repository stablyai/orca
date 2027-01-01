import type { AgentJournalTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import {
  automationRunFailure,
  type AutomationRunFailureCodeFields
} from '#shared/automations/history/automation-run-failure-copy'
import { refusalIsTransientStartFailure } from '#shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import type { BotTurnEnd } from '../runs/bot-run-turn-watch'

/** How a run's failed turn ended beyond its outcome: cut before it recorded one, or refused before it opened. */
export function botTurnFailureFields(
  ended: Extract<BotTurnEnd, { outcome: AgentJournalTurnOutcome }>,
  agent: string
): { error?: string } & AutomationRunFailureCodeFields &
  ReturnType<typeof botTurnStartFailureFlags> {
  return {
    ...(ended.interrupted
      ? automationRunFailure('agentInterruptedOpenChat', {
          agent: formatAgentTypeLabel(agent)
        })
      : {}),
    ...botTurnStartFailureFlags(ended)
  }
}

/** Pre-start failure flags for a bot turn end rejected before any turn opened. */
export function botTurnStartFailureFlags(
  ended: Extract<BotTurnEnd, { outcome: AgentJournalTurnOutcome }>
): { notStarted?: true; retryableStartFailure?: true } {
  if (
    ended.followedFallback ||
    ended.followedLimit ||
    (ended.refused !== true && ended.refusal === undefined)
  ) {
    return {}
  }
  return {
    notStarted: true,
    ...(refusalIsTransientStartFailure(ended.refusal)
      ? { retryableStartFailure: true as const }
      : {})
  }
}
