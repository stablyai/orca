import { customAcpAgentPermissionModes } from '#shared/acp/custom-acp-agents'
import type {
  AgentChatPermissionChoice,
  AgentChatPermissionMode,
  NewChatPermissionSettings
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { Bot } from '#shared/bot-types'
import { resolveBotAutomationPermissionMode } from '#shared/bots/permissions/bot-external-reach-policy'

type ResolveBotPermissionOptions = {
  explicitPermissionMode?: AgentChatPermissionChoice
  /** Original bot agent when a cross-agent `agentSetup` overrides `bot.agent` for an automation run. */
  ceilingAgent?: Bot['agent']
}

export function botDeclaredPermissionModes(
  settings: NewChatPermissionSettings | null | undefined,
  agent: string
): readonly AgentChatPermissionMode[] | undefined {
  const customConfig = settings?.customAcpAgents?.find((entry) => entry.id === agent)
  return customConfig ? customAcpAgentPermissionModes(customConfig) : undefined
}

export function resolveBotPermissionMode(
  settings: NewChatPermissionSettings,
  bot: Pick<Bot, 'agent' | 'permissionMode'>,
  options?: ResolveBotPermissionOptions
): string | undefined {
  const ceilingAgent = options?.ceilingAgent
  const ceilingBot =
    ceilingAgent && ceilingAgent !== bot.agent
      ? { agent: ceilingAgent, permissionMode: bot.permissionMode }
      : undefined
  return resolveBotAutomationPermissionMode({
    bot,
    ceilingBot,
    settings,
    declaredModes: botDeclaredPermissionModes(settings, bot.agent),
    ceilingDeclaredModes: ceilingBot
      ? botDeclaredPermissionModes(settings, ceilingBot.agent)
      : undefined,
    explicitPermissionMode: options?.explicitPermissionMode
  })
}
