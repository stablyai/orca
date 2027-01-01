import { chatAsksNoApprovals } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import {
  describeBotExternalReach,
  isExternalFullAccessRisk,
  resolveEffectiveBotPermissionMode,
  resolveSafeApprovalPermissionMode,
  type BotExternalReachDescription
} from '#shared/bots/permissions/bot-external-reach-policy'
import type {
  AgentChatPermissionChoice,
  AgentChatPermissionMode
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { Bot } from '#shared/bot-types'
import { botAgentPermissionSupport } from '../bot-agent-permission-support'
import { useBotDefaultPermission } from '../settings-view/use-bot-new-chat-permission'

type BotExternalReachRiskState = {
  reach: BotExternalReachDescription
  effectiveMode: AgentChatPermissionChoice | null
  isRisky: boolean
  asksNoApprovals: boolean
  safeMode: AgentChatPermissionMode | null
}

/** Derives whether a bot combines external reach with Full access, using its host's own permission settings. */
export function useBotExternalReachRisk(bot: Bot): BotExternalReachRiskState {
  const reach = describeBotExternalReach(bot)
  const defaultPermission = useBotDefaultPermission(bot)
  const support = botAgentPermissionSupport(bot.agent, bot.hostId)
  const asksNoApprovals = chatAsksNoApprovals(bot.agent)
  const effectiveMode = bot.permissionMode
    ? resolveEffectiveBotPermissionMode(bot, null, support?.modes)
    : defaultPermission.status === 'ready'
      ? defaultPermission.choice
      : null
  const isRisky = isExternalFullAccessRisk(bot, { effectiveMode })
  const safeMode = resolveSafeApprovalPermissionMode(bot.agent, support?.modes)
  return {
    reach,
    effectiveMode,
    isRisky,
    asksNoApprovals,
    safeMode
  }
}
