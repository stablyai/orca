import { botSettingsKey } from '@/lib/bots/settings/bot-settings-place'
import { BotFaceIcon } from '@/components/icons/BotFaceIcon'
import { translate } from '@/i18n/i18n'
import type { SettingsNavSection } from '@/components/settings/navigation/settings-navigation-types'
import { botWorkChoiceCopy } from '@/components/settings/bots/BotWorkChoiceRows'
import { BOT_WORK_SWITCHES } from '#shared/bots/settings/bot-work-switches'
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
      icon: BotFaceIcon,
      searchKeywords: botsSearchKeywords(),
      searchEntries: [
        {
          title: translate('settings.bots.title', 'Bots'),
          keywords: [translate('settings.bots.connectors', 'Connectors')]
        },
        {
          title: translate('settings.bots.enable', 'Enable bots'),
          description: translate(
            'settings.bots.enableDescription',
            'Show local and remote bots and let local bots receive messages and run automations. Turning this off hides bots but keeps files, memory and chats.'
          ),
          keywords: botsSearchKeywords()
        },
        {
          title: translate('settings.bots.askAgentSwitch', 'Ask before switching a bot’s agent'),
          description: translate(
            'settings.bots.askAgentSwitchDescription',
            'Switching agents in Home Chat also changes the bot’s default agent.'
          ),
          keywords: botsSearchKeywords()
        },
        {
          title: translate('settings.bots.queueFollowUps', 'Queue follow-ups while a bot works'),
          description: translate(
            'settings.bots.queueFollowUpsDescription',
            'Wait until the bot finishes. When off, it reads follow-ups at its next step. Slack is unaffected.'
          ),
          keywords: botsSearchKeywords()
        },
        {
          title: translate('settings.bots.activityHistoryLimit', 'Activity sidebar history limit'),
          description: translate(
            'settings.bots.activityHistoryLimitDescription',
            'Initial number of waits shown in each ended and archived one-time bot wait list in the Activity sidebar. Use Show more to expand; pending waits, running jobs, and recurring schedules are always shown.'
          ),
          keywords: [
            ...botsSearchKeywords(),
            translate('settings.bots.activityHistoryLimitKeywordActivity', 'activity'),
            translate('settings.bots.activityHistoryLimitKeywordHistory', 'history'),
            translate('settings.bots.activityHistoryLimitKeywordArchive', 'archive'),
            translate('settings.bots.activityHistoryLimitKeywordWaits', 'waits')
          ]
        },
        ...BOT_WORK_SWITCHES.map(({ key }) => ({
          ...botWorkChoiceCopy(key, translate),
          keywords: botsSearchKeywords()
        })),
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
              connector.id !== 'teams' &&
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
