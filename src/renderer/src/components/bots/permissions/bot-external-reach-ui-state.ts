// Pure UI-state helpers for bot external-reach permission warnings and top banners.
import { chatAsksNoApprovals } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import {
  describeBotExternalReach,
  isExternalFullAccessRisk,
  resolveEffectiveBotPermissionMode,
  resolveSafeApprovalPermissionMode,
  type BotExternalReachDescription
} from '#shared/bots/permissions/bot-external-reach-policy'
import {
  isAgentChatPermissionMode,
  type AgentChatPermissionChoice,
  type AgentChatPermissionMode
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { Bot } from '#shared/bot-types'
import type { SessionOptionDescriptor } from '#shared/native-chat/input/native-chat-session-options'

export type BotExternalReachRiskState = {
  reach: BotExternalReachDescription
  effectiveMode: AgentChatPermissionChoice | null
  isRisky: boolean
  asksNoApprovals: boolean
  safeMode: AgentChatPermissionMode | null
}

/** Reads the displayed chat session's live permission choice from its option snapshot, if known. */
export function sessionPermissionModeFromSnapshot(
  snapshot?: readonly SessionOptionDescriptor[] | null
): AgentChatPermissionChoice | null {
  const option = snapshot?.find((entry) => entry.id === 'permissionMode')
  if (option?.kind.type !== 'select') {
    return null
  }
  const value = option.kind.currentValue
  return value === 'own' || isAgentChatPermissionMode(value) ? value : null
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
  sessionPermissionMode?: AgentChatPermissionChoice | null
}): BotExternalReachRiskState {
  const { bot, defaultPermission, declaredModes, sessionPermissionMode } = input
  const reach = describeBotExternalReach(bot)
  const asksNoApprovals = chatAsksNoApprovals(bot.agent)
  const botEffectiveMode = bot.permissionMode
    ? resolveEffectiveBotPermissionMode(bot, null, declaredModes)
    : defaultPermission.status === 'ready'
      ? defaultPermission.choice
      : null
  const effectiveMode = sessionPermissionMode ?? botEffectiveMode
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
