import { customAcpAgentPermissionModes } from '#shared/acp/custom-acp-agents'
import type {
  AgentChatPermissionChoice,
  AgentChatPermissionMode,
  NewChatPermissionSettings
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { Bot } from '#shared/bot-types'
import { resolveBotAutomationPermissionMode } from '#shared/bots/permissions/bot-external-reach-policy'

type ResolveBotPermissionOptions = {
  externalInput?: boolean
  explicitPermissionMode?: AgentChatPermissionChoice
  explicitPermissionModeOwnerAuthorized?: boolean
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
  bot: Pick<Bot, 'agent' | 'permissionMode' | 'allowExternalFullAccess'>,
  options?: ResolveBotPermissionOptions
): string | undefined {
  return resolveBotAutomationPermissionMode({
    bot,
    settings,
    declaredModes: botDeclaredPermissionModes(settings, bot.agent),
    externalInput: options?.externalInput,
    explicitPermissionMode: options?.explicitPermissionMode,
    explicitPermissionModeOwnerAuthorized: options?.explicitPermissionModeOwnerAuthorized
  })
}
