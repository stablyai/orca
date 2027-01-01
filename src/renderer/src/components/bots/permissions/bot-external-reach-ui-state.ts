// Pure UI-state helpers for bot external-reach permission warnings and top banners.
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

export type BotExternalReachRiskState = {
  reach: BotExternalReachDescription
  effectiveMode: AgentChatPermissionChoice | null
  isRisky: boolean
  asksNoApprovals: boolean
  safeMode: AgentChatPermissionMode | null
}

/** True when a bot tab group should show a top banner (paused or owner-visible downgrade notice). */
export function botHasTopBanner(
  bot: Pick<Bot, 'paused' | 'externalReachAutoDowngradeNotice' | 'shareViewer'> | null
): boolean {
  return Boolean(bot && (bot.paused || (bot.externalReachAutoDowngradeNotice && !bot.shareViewer)))
}

/** Pure derivation of external-reach risk state from the bot, resolved default permission, and declared modes. */
export function resolveBotExternalReachRiskState(input: {
  bot: Bot
  defaultPermission: { status: 'ready'; choice: AgentChatPermissionChoice } | { status: 'unknown' }
  declaredModes?: readonly AgentChatPermissionMode[] | null
}): BotExternalReachRiskState {
  const { bot, defaultPermission, declaredModes } = input
  const reach = describeBotExternalReach(bot)
  const asksNoApprovals = chatAsksNoApprovals(bot.agent)
  const effectiveMode = bot.permissionMode
    ? resolveEffectiveBotPermissionMode(bot, null, declaredModes)
    : defaultPermission.status === 'ready'
      ? defaultPermission.choice
      : null
  const isRisky = isExternalFullAccessRisk(bot, { effectiveMode })
  const safeMode = resolveSafeApprovalPermissionMode(bot.agent, declaredModes)
  return {
    reach,
    effectiveMode,
    isRisky,
    asksNoApprovals,
    safeMode
  }
}
