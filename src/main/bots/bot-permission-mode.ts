import { customAcpAgentPermissionModes } from '#shared/acp/custom-acp-agents'
import { newChatPermissionMode } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { Bot } from '#shared/bot-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

export function resolveBotPermissionMode(
  settings: Pick<GlobalSettings, 'customAcpAgents'>,
  bot: Pick<Bot, 'agent' | 'permissionMode'>
): string | undefined {
  if (!bot.permissionMode) {
    return undefined
  }
  const customConfig = settings.customAcpAgents?.find((entry) => entry.id === bot.agent)
  return (
    newChatPermissionMode(
      bot.agent,
      bot.permissionMode,
      customConfig ? customAcpAgentPermissionModes(customConfig) : undefined
    ) ?? undefined
  )
}
