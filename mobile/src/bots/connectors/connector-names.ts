// The services a phone bot's own record says it has, for its Settings row.
import { BOT_CONNECTOR_NAMES } from '../../../../src/shared/bots/bot-templates'
import {
  botDiscordServers,
  botLarkApps,
  botLarkServiceName,
  botLinearWorkspaces,
  botMembersFrom,
  botSlackApps,
  botTelegramBots
} from '../../../../src/shared/bot-types'
import { CONNECTOR_SOURCE_NAMES } from '../../../../src/shared/connectors/external-conversation-link'
import type { BotAccessConnector } from '../../../../src/shared/bots/bot-access-reach'
import type { Translate } from '../../i18n/mobile-i18n'
import type { PhoneBot } from '../core/host-bots-operations'

/** The services the bot's own record says it has, for the Settings row. */
export function connectorNames(bot: PhoneBot, hasHooks: boolean, t: Translate): string[] {
  // A new connector fails the type check here until it is named.
  const names: Record<BotAccessConnector, string[]> = {
    slack:
      botSlackApps(bot).length > 0 || botMembersFrom(bot.members, 'slack').length > 0
        ? [BOT_CONNECTOR_NAMES.slack]
        : [],
    linear: botLinearWorkspaces(bot).map(() => BOT_CONNECTOR_NAMES.linear),
    discord: botDiscordServers(bot).map(() => CONNECTOR_SOURCE_NAMES.discord),
    telegram: botTelegramBots(bot).map(() => CONNECTOR_SOURCE_NAMES.telegram),
    lark: botLarkApps(bot).map(botLarkServiceName),
    dingtalk: bot.dingtalkApp ? [CONNECTOR_SOURCE_NAMES.dingtalk] : [],
    github: bot.github ? [BOT_CONNECTOR_NAMES.github] : []
  }
  return [
    ...new Set(Object.values(names).flat()),
    ...(bot.google === true ? [BOT_CONNECTOR_NAMES.google] : []),
    ...(hasHooks ? [t('bots.webhooks.name', 'Webhooks')] : [])
  ]
}
