import { botSettingsKey } from '@/lib/bots/settings/bot-settings-place'
import { BotFaceIcon } from '@/components/icons/BotFaceIcon'
import { translate } from '@/i18n/i18n'
import type { SettingsNavSection } from '@/components/settings/navigation/settings-navigation-types'
import { botAgentLabel } from '@/components/bots/core/bot-presentation'
import { ACCOUNT_CONNECTORS } from '@/components/bots/connectors/bot-connectors'
import {
  BOTS_SETTINGS_SECTION_ID,
  botSettingsSectionId
} from '@/components/settings/bots/bot-settings-section-ids'
import type { SettingsNavigationBuildOptions } from './settings-navigation-build-options'
import {
  botsSearchKeywords,
  getWorkspaceCleanupSettingsSearchParts
} from '../workspace-cleanup/workspace-cleanup-settings-search'

// Bots live on this computer; a web client has none of its own.

/** The Bots page, under Set Up. */
export function buildBotsPageSettingsSections({
  isWebClient,
  botsEnabled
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
      icon: BotFaceIcon,
      searchKeywords: botsSearchKeywords(),
      searchEntries: [
        {
          title: translate('settings.bots.title', 'Bots'),
          keywords: [translate('settings.bots.connectors', 'Connectors')]
        },
        {
          title: translate('settings.bots.queueFollowUps', 'Queue follow-ups while a bot works'),
          description: translate(
            'settings.bots.queueFollowUpsDescription',
            'Wait until the bot finishes. When off, it reads follow-ups at its next step. Slack is unaffected.'
          ),
          keywords: botsSearchKeywords()
        },
        ...(botsEnabled
          ? [
              {
                title: translate(
                  'settings.bots.showChatTabAvatars',
                  'Show bot avatar in chat tabs'
                ),
                description: translate(
                  'settings.bots.showChatTabAvatarsDescription',
                  'Show the bot’s picture on each of its chat tabs. Turn off to leave more room for tab titles.'
                )
              }
            ]
          : []),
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
  bots
}: SettingsNavigationBuildOptions): SettingsNavSection[] {
  if (isWebClient || !botsEnabled) {
    return []
  }
  return bots.map((bot) => ({
    id: botSettingsSectionId(botSettingsKey(bot)),
    title: bot.name,
    description: botAgentLabel(bot.agent),
    icon: BotFaceIcon,
    searchEntries: [
      {
        title: bot.name,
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
    group: 'bots'
  }))
}
