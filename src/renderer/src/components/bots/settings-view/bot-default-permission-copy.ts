// @protected-copy scope=file
// Wording for a bot's inherited default permission and any mode fallback.
import { nativeChatPermissionModeLabel } from '@/lib/agent-session/options/native-chat-permission-mode-labels'
import type { Translate } from '@/i18n/use-translate'
import {
  resolveNewChatPermissionForSettings,
  type AgentChatPermissionChoice,
  type AgentChatPermissionMode
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { isAgentFullAccessBlocked } from '#shared/agent-launch/permissions/agent-full-access-policy'
import type { AgentPickerKeptDefaultPermission } from '#shared/agent-launch/picker/agent-launch-picker'
import type { BotAgent } from '#shared/bot-types'
import { botAgentLabel } from '../core/bot-presentation'
import type { HostStructuredAgentsStatuses } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import type { BotHostPermissionState } from './use-bot-new-chat-permission'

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
  executionHostId,
  statuses,
  t
}: {
  agent: BotAgent
  fellBackFrom: AgentChatPermissionMode | null
  resolvedLabel: string
  hostLabel: string | null
  executionHostId?: string
  statuses?: HostStructuredAgentsStatuses
  t: Translate
}): string {
  if (fellBackFrom) {
    const configured = nativeChatPermissionModeLabel(fellBackFrom, t)
    // Every agent with chat modes has Full access, so only the team's rule can take it away.
    if (fellBackFrom === 'full-access' && isAgentFullAccessBlocked()) {
      return t(
        'settings.bots.permissionDefaultTooltipTeamDisabled',
        '{{configured}} is turned off by your team, so it starts in {{mode}}.',
        { configured, mode: resolvedLabel }
      )
    }
    const agentName = botAgentLabel(agent, executionHostId, statuses)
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

export function botKeptDefaultPermission({
  agent,
  hostPermission,
  hostLabel,
  hostName,
  badgeLabel,
  executionHostId,
  t
}: {
  agent: BotAgent
  hostPermission: BotHostPermissionState
  hostLabel: string | null
  hostName: string
  badgeLabel: string
  executionHostId?: string
  t: Translate
}): AgentPickerKeptDefaultPermission {
  if (hostPermission.status === 'offline') {
    return {
      status: 'unavailable',
      label: botDefaultPermissionOfflineLabel(hostName, t),
      badgeLabel
    }
  }
  if (hostPermission.status === 'ready') {
    const resolved = resolveNewChatPermissionForSettings(agent, hostPermission.settings)
    if (resolved) {
      const resolvedLabel = botDefaultPermissionLabel(resolved.choice, t)
      return {
        status: 'ready',
        choice: resolved.choice,
        badgeLabel,
        tooltip: botDefaultPermissionTooltip({
          agent,
          fellBackFrom: resolved.fellBackFrom,
          resolvedLabel,
          hostLabel,
          executionHostId,
          t
        })
      }
    }
  }
  return {
    status: 'unavailable',
    label: botDefaultPermissionUnknownLabel(t),
    badgeLabel
  }
}
