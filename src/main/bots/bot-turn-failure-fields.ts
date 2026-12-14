import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import { tuiAgentDisplayName } from '../../shared/agent-launch/catalog/tui-agent-display-names'
import {
  automationRunFailure,
  type AutomationRunFailureCodeFields
} from '../../shared/automations/history/automation-run-failure-copy'
import { botTurnStartFailureFlags, type BotTurnEnd } from './bot-run-turn-watch'

/** How a run's failed turn ended beyond its outcome: cut before it recorded one, or refused before it opened. */
export function botTurnFailureFields(
  ended: Extract<BotTurnEnd, { outcome: AgentJournalTurnOutcome }>,
  agent: string
): { error?: string } & AutomationRunFailureCodeFields &
  ReturnType<typeof botTurnStartFailureFlags> {
  return {
    ...(ended.interrupted
      ? automationRunFailure('agentInterruptedOpenChat', {
          agent: tuiAgentDisplayName(agent) ?? 'Agent'
        })
      : {}),
    ...botTurnStartFailureFlags(ended)
  }
}
