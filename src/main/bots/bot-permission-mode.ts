import { customAcpAgentPermissionModes } from '#shared/acp/custom-acp-agents'
import type {
  AgentChatPermissionChoice,
  NewChatPermissionSettings
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { Bot } from '#shared/bot-types'
import { resolveBotAutomationPermissionMode } from '#shared/bots/permissions/bot-external-reach-policy'

type ResolveBotPermissionOptions = {
  externalInput?: boolean
  explicitPermissionMode?: AgentChatPermissionChoice
}

export function resolveBotPermissionMode(
  settings: NewChatPermissionSettings,
  bot: Pick<Bot, 'agent' | 'permissionMode' | 'allowExternalFullAccess'>,
  options?: ResolveBotPermissionOptions
): string | undefined {
  const customConfig = settings.customAcpAgents?.find((entry) => entry.id === bot.agent)
  return resolveBotAutomationPermissionMode({
    bot,
    settings,
    declaredModes: customConfig ? customAcpAgentPermissionModes(customConfig) : undefined,
    externalInput: options?.externalInput,
    explicitPermissionMode: options?.explicitPermissionMode
  })
}
