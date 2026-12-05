import type { IntegrationCardStatusTone } from '@/components/integrations/presentation/integration-card-shell'
import { translate } from '@/i18n/i18n'
import { botDiscordState, type BotDiscordView } from '@/lib/bot-discord-state'
import type { Bot, BotDiscordGuild } from '../../../../../shared/bot-types'
import { BOT_DISCORD_OFF } from '../../../../../shared/connector-bot-discord-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../../../shared/connector-bot-slack-contract'
import { signedOutConnectorFace } from '../orca-cloud-sign-in'
import { botDiscordErrorMessage, discordMention } from './bot-discord-copy'

export type DiscordCardFace = {
  description: string
  status: { label: string; tone: IntegrationCardStatusTone } | null
  /** The bot's Discord bot works and is in this server. */
  reachable: boolean
}

const attention = (label: string): DiscordCardFace['status'] => ({ label, tone: 'attention' })

/** One row of the bot's Discord: a server it is in, or (null) its Discord bot before it joins one. */
export function discordCardFace(
  bot: Pick<Bot, 'id' | 'name'>,
  guild: BotDiscordGuild | null,
  view: BotDiscordView,
  hostName: string | null
): DiscordCardFace {
  if (view.status === 'loading') {
    return {
      description: discordMention(bot),
      status: {
        label: translate('settings.bots.discordStatus.checking', 'Checking'),
        tone: 'neutral'
      },
      reachable: false
    }
  }
  if (view.status === 'failed' && view.error === BOT_SLACK_DESKTOP_ERRORS.signedOut) {
    return { ...signedOutConnectorFace(), reachable: false }
  }
  if (view.status !== 'ready') {
    return {
      description: botDiscordErrorMessage(
        view.status === 'off' ? BOT_DISCORD_OFF : view.error,
        hostName
      ),
      status: {
        label: translate('settings.bots.discordStatus.unknown', 'Can’t check'),
        tone: 'neutral'
      },
      reachable: false
    }
  }
  const state = botDiscordState(view, bot.id)
  if (state.state !== 'ready') {
    return {
      description:
        state.state === 'broken' && state.reason === 'token_revoked'
          ? translate(
              'bots.discord.connection.tokenRevoked',
              'Discord no longer accepts its bot token. Paste a new one.'
            )
          : translate(
              'bots.discord.connection.setUpAgain',
              'Its Discord bot stopped answering. Set it up again.'
            ),
      status: attention(translate('settings.bots.discordStatus.needsToken', 'Needs a new token')),
      reachable: false
    }
  }
  if (guild === null) {
    return {
      description: translate(
        'bots.discord.connection.noServer',
        'Add {{name}} to a server so people can reach it.',
        { name: state.botName || bot.name }
      ),
      status: attention(translate('settings.bots.discordStatus.noServer', 'Not in a server')),
      reachable: false
    }
  }
  return { description: discordMention(bot, state.botName), status: null, reachable: true }
}
