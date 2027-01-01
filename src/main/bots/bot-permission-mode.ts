import { customAcpAgentPermissionModes } from '#shared/acp/custom-acp-agents'
import type {
  AgentChatPermissionChoice,
  AgentChatPermissionMode,
  NewChatPermissionSettings
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { Bot } from '#shared/bot-types'
import {
  resolveBotAutomationPermissionMode,
  resolveExistingChatAutomationPermission
} from '#shared/bots/permissions/bot-external-reach-policy'

type ResolveBotPermissionOptions = {
  explicitPermissionMode?: AgentChatPermissionChoice
  /** Original bot agent when a cross-agent `agentSetup` overrides `bot.agent` for an automation run. */
  ceilingAgent?: Bot['agent']
}

const UNSUPPORTED_SESSION_PERMISSION_ERROR =
  "Could not apply the bot's permission mode to this chat before running the automation."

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

/** Fails closed when starting a new session whose agent cannot enforce an explicit or cross-agent ceiling. */
export function assertBotSessionPermissionSupported(
  settings: NewChatPermissionSettings,
  bot: Pick<Bot, 'agent' | 'permissionMode'>,
  options?: ResolveBotPermissionOptions
): void {
  if (options?.explicitPermissionMode === undefined && options?.ceilingAgent === undefined) {
    return
  }
  const ceilingAgent = options.ceilingAgent
  const ceilingBot =
    ceilingAgent && ceilingAgent !== bot.agent
      ? { agent: ceilingAgent, permissionMode: bot.permissionMode }
      : undefined
  const botModes = botDeclaredPermissionModes(settings, bot.agent)
  const required = resolveExistingChatAutomationPermission({
    bot,
    ceilingBot,
    chatAgent: bot.agent,
    chatPermissionMode: undefined,
    explicitPermissionMode: options.explicitPermissionMode,
    settings,
    declaredModes: botModes,
    botDeclaredModes: botModes,
    ceilingDeclaredModes: ceilingBot
      ? botDeclaredPermissionModes(settings, ceilingBot.agent)
      : undefined
  })
  if (required === 'unsupported') {
    throw new Error(UNSUPPORTED_SESSION_PERMISSION_ERROR)
  }
}
