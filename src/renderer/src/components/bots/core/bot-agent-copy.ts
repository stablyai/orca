import { findAgentCopy, type AgentCopySettings } from '#shared/agent-launch/catalog/agent-copies'
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'

export function botCopyName(
  bot: Pick<Bot, 'agent' | 'agentCopy' | 'hostId'>,
  copies: AgentCopySettings['agentCopies']
): string | undefined {
  if (!bot.agentCopy || bot.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return undefined
  }
  const copy = findAgentCopy({ agentCopies: copies }, bot.agentCopy)
  return copy?.agent === bot.agent ? copy.name : undefined
}
