import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { Bot } from '#shared/bot-types'
import { botAgentPermissionSupport } from '../bot-agent-permission-support'
import { useBotDefaultPermission } from '../settings-view/use-bot-new-chat-permission'
import {
  resolveBotExternalReachRiskState,
  type BotExternalReachRiskState
} from './bot-external-reach-ui-state'

/** Derives whether a bot combines external reach with Full access, using its host's own permission settings. */
export function useBotExternalReachRisk(
  bot: Bot,
  sessionPermissionMode?: AgentChatPermissionChoice | null
): BotExternalReachRiskState {
  const support = botAgentPermissionSupport(bot.agent, bot.hostId)
  const defaultPermission = useBotDefaultPermission(bot, { declaredModes: support?.modes })
  return resolveBotExternalReachRiskState({
    bot,
    defaultPermission,
    declaredModes: support?.modes,
    sessionPermissionMode
  })
}
