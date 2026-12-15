import { Bot as BotIcon } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { SettingsNavSection } from '@/components/settings/navigation/settings-navigation-types'
import { botAgentLabel } from '@/components/bots/bot-presentation'
import { ACCOUNT_CONNECTORS } from '@/components/bots/bot-connectors'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  BOTS_SETTINGS_SECTION_ID,
  botSettingsSectionId,
  botSettingsTargetId
} from '@/components/settings/bots/bot-settings-section-ids'
import type { SettingsNavigationBuildOptions } from './settings-navigation-build-options'
import { getWorkspaceCleanupSettingsSearchParts } from '../workspace-cleanup/workspace-cleanup-settings-search'

/** The Bots page, under Set Up. */
export function buildBotsPageSettingsSections({
  isWebClient
}: SettingsNavigationBuildOptions): SettingsNavSection[] {
  // Shown with bots off too: it holds the switch that turns them back on.
  if (isWebClient) {
    return []
  }
  return [
    {
      id: BOTS_SETTINGS_SECTION_ID,
      title: translate('settings.bots.title', 'Bots'),
      description: translate(
        'settings.bots.description',
        'Your AI teammate with a name, memory and automations.'
      ),
      icon: BotIcon,
      searchEntries: [
        {
          title: translate('settings.bots.title', 'Bots'),
          keywords: [translate('settings.bots.connectors', 'Connectors')]
        },
        {
          title: translate('settings.bots.queueFollowUps', 'Queue follow-ups while a bot works'),
          description: translate(
            'settings.bots.queueFollowUpsDescription',
            'On, a message you send while a bot is working waits until it finishes. Off, the bot picks it up at its next step. Slack messages aren’t affected.'
          )
        },
        getWorkspaceCleanupSettingsSearchParts().botWorkspaces
      ],
      group: 'setup'
    }
  ]
}

/** One page per bot in the Bots group, as each project gets one. */
export function buildBotSettingsSections({
  isWebClient,
  botsEnabled,
  bots,
  botHostLabels
}: SettingsNavigationBuildOptions): SettingsNavSection[] {
  if (isWebClient || !botsEnabled) {
    return []
  }
  const names = new Map<string, number>()
  for (const bot of bots) {
    const name = bot.name.trim().toLowerCase()
    names.set(name, (names.get(name) ?? 0) + 1)
  }
  return bots.map((bot) => {
    const sameName = (names.get(bot.name.trim().toLowerCase()) ?? 0) > 1
    const botHostLabel = !sameName
      ? undefined
      : bot.hostId === LOCAL_EXECUTION_HOST_ID
        ? translate('components.settings.hostScope.thisComputer', 'This computer')
        : botHostLabels?.get(bot.hostId)
    const title = botHostLabel ? `${bot.name} · ${botHostLabel}` : bot.name
    return {
      id: botSettingsSectionId(botSettingsTargetId(bot)),
      title,
      botHostLabel,
      description: botAgentLabel(bot.agent),
      icon: BotIcon,
      searchEntries: [
        {
          title,
          keywords: [
            translate('settings.bots.soul', 'Soul'),
            translate('settings.bots.memory', 'Memory'),
            translate('settings.bots.permissions', 'Permissions'),
            translate('settings.bots.notifications', 'Notifications'),
            translate('settings.bots.connectors', 'Connectors'),
            // Not Webhooks or gated connectors: only the host/cloud knows whether they're offered.
            ...ACCOUNT_CONNECTORS.filter(
              (connector) =>
                connector.available &&
                connector.id !== 'discord' &&
                connector.id !== 'telegram' &&
                connector.id !== 'lark'
            ).map((connector) => connector.label),
            translate('settings.bots.whoCanAsk', 'Who can ask {{bot}}', { bot: bot.name })
          ]
        }
      ],
      group: 'bots',
      bot
    }
  })
}
