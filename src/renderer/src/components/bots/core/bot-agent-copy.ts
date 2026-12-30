import {
  findAgentCopy,
  type AgentCopy,
  type AgentCopySettings
} from '#shared/agent-launch/catalog/agent-copies'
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

export function botCopyChoices(
  bot: Pick<Bot, 'agent' | 'agentCopy' | 'hostId'>,
  copies: readonly AgentCopy[]
) {
  // Only the ID is known for a paired bot. Keep it selected until the user chooses the base.
  if (bot.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return bot.agentCopy ? [{ id: bot.agentCopy, title: bot.agentCopy }] : []
  }
  return copies
    .filter((copy) => copy.agent === bot.agent)
    .map((copy) => ({
      id: copy.id,
      title: copy.name
    }))
}
