// @protected-copy scope=file
// Wording for a bot's inherited default permission and any mode fallback.
import { nativeChatPermissionModeLabel } from '@/components/native-chat/session/options/controls/native-chat-permission-mode-labels'
import type { Translate } from '@/i18n/use-translate'
import type {
  AgentChatPermissionChoice,
  AgentChatPermissionMode
} from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { BotAgent } from '../../../../shared/bot-types'
import { botAgentLabel } from './bot-presentation'

export function botDefaultPermissionBadgeLabel(t: Translate): string {
  return t('settings.bots.permissionDefaultShort', 'Default')
}

export function botDefaultPermissionLabel(choice: AgentChatPermissionChoice, t: Translate): string {
  return choice === 'own'
    ? t('settings.agents.permissionOwnShort', 'Own settings')
    : nativeChatPermissionModeLabel(choice, t)
}

export function botDefaultPermissionTooltip({
  agent,
  fellBackFrom,
  resolvedLabel,
  hostLabel,
  t
}: {
  agent: BotAgent
  fellBackFrom: AgentChatPermissionMode | null
  resolvedLabel: string
  hostLabel: string | null
  t: Translate
}): string {
  if (fellBackFrom) {
    const configured = nativeChatPermissionModeLabel(fellBackFrom, t)
    const agentName = botAgentLabel(agent)
    return hostLabel
      ? t(
          'settings.bots.permissionDefaultTooltipFallbackOnHost',
          'From Settings → Agents on {{host}}. {{agent}} has no {{configured}}, so it starts in {{mode}}.',
          { host: hostLabel, agent: agentName, configured, mode: resolvedLabel }
        )
      : t(
          'settings.bots.permissionDefaultTooltipFallback',
          'From Settings → Agents. {{agent}} has no {{configured}}, so it starts in {{mode}}.',
          { agent: agentName, configured, mode: resolvedLabel }
        )
  }
  return hostLabel
    ? t('settings.bots.permissionDefaultTooltipOnHost', 'From Settings → Agents on {{host}}', {
        host: hostLabel
      })
    : t('settings.bots.permissionDefaultTooltip', 'From Settings → Agents')
}

export function botDefaultPermissionOfflineLabel(hostName: string, t: Translate): string {
  return t('settings.bots.permissionHostOffline', '{{host}} offline', { host: hostName })
}

export function botDefaultPermissionUnknownLabel(t: Translate): string {
  return t('settings.bots.permissionUnknown', 'Unknown')
}
