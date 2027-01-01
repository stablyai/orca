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
  AGENT_CHAT_PERMISSION_MODES,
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
  /** True when external reach is actively paired with effective Full access. */
  isExternalFullAccess: boolean
  /** True while an auto-downgrade has not yet verified narrowing every Home chat and group seat. */
  pendingPermissionSync: boolean
  asksNoApprovals: boolean
  safeMode: AgentChatPermissionMode | null
}

/** Reads the displayed chat session's live permission choice from its option snapshot, accounting for
 *  pending `activeValue` transitions and agent-reported modes when `currentValue === 'own'`. */
export function sessionPermissionModeFromSnapshot(
  snapshot?: readonly SessionOptionDescriptor[] | null
): AgentChatPermissionChoice | null {
  const option = snapshot?.find((entry) => entry.id === 'permissionMode')
  if (option?.kind.type !== 'select') {
    return null
  }
  const reported = option.kind.reportedValue
  const resolve = (value: string | undefined): AgentChatPermissionChoice | null => {
    if (value === 'own') {
      return isAgentChatPermissionMode(reported) ? reported : 'own'
    }
    return isAgentChatPermissionMode(value) ? value : null
  }
  const active = resolve(option.activeValue)
  const current = resolve(option.kind.currentValue)
  if (active === 'full-access' || current === 'full-access') {
    return 'full-access'
  }
  return active ?? current
}

/** Picks the safest supported approval mode offered by the displayed chat session (falling back to
 *  the bot's safe mode only when the session snapshot has not listed permission choices yet). */
export function sessionSafeApprovalModeFromSnapshot(
  snapshot: readonly SessionOptionDescriptor[] | null | undefined,
  fallbackSafeMode: AgentChatPermissionMode | null
): AgentChatPermissionMode | null {
  const option = snapshot?.find((entry) => entry.id === 'permissionMode')
  if (option?.kind.type !== 'select' || option.kind.choices.length === 0) {
    return fallbackSafeMode
  }
  const supported = option.kind.choices
    .map((choice) => choice.value)
    .filter(isAgentChatPermissionMode)
  if (supported.includes('ask')) {
    return 'ask'
  }
  return (
    AGENT_CHAT_PERMISSION_MODES.find(
      (mode) => mode !== 'full-access' && supported.includes(mode)
    ) ?? null
  )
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
  const isExternalFullAccess = isExternalFullAccessRisk(bot, { effectiveMode })
  const pendingPermissionSync = bot.pendingAutoDowngradePermissionSync === true
  const isRisky = isExternalFullAccess || pendingPermissionSync
  const safeMode = resolveSafeApprovalPermissionMode(bot.agent, declaredModes)
  return {
    reach,
    effectiveMode,
    isRisky,
    isExternalFullAccess,
    pendingPermissionSync,
    asksNoApprovals,
    safeMode
  }
}
