import { translate } from '@/i18n/i18n'
import { BOT_DISCORD_OFF } from '../../../../../shared/connector-bot-discord-contract'
import type { Bot } from '../../../../../shared/bot-types'
import { HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { hostSetupErrorMessage } from '../bot-host-copy'
import { brandName } from '../../../../../shared/quibo/branding'

/** What to tell the owner for a Discord error code, the cloud's or the host's; `hostName` names a server. */
export function botDiscordErrorMessage(code: string, hostName: string | null): string {
  const onHost = hostSetupErrorMessage(code, 'Discord', hostName)
  if (onHost) {
    return onHost
  }
  switch (code) {
    case BOT_DISCORD_OFF:
      return translate('bots.discord.errors.off', 'Discord isn’t available yet.')
    case 'discord_not_allowed':
      return translate(
        'bots.discord.errors.notAllowed',
        'Discord isn’t enabled for this Orca account yet.'
      )
    case 'discord_capacity_reached':
      return translate(
        'bots.discord.errors.capacityReached',
        "Orca can't be added to more Discord servers right now. Try again later."
      )
    case 'not_linked':
      return translate(
        'bots.discord.errors.notLinked',
        'Link your Discord account first, then try again.'
      )
    case 'not_installed':
      return translate(
        'bots.discord.errors.notInstalled',
        'Orca isn’t installed in that Discord server.'
      )
    case 'not_connected':
      return translate(
        'bots.discord.errors.notConnected',
        'That Discord server is already disconnected.'
      )
    case 'not_a_member':
      return translate(
        'bots.discord.errors.notAMember',
        'Your linked Discord account must be a member of that server.'
      )
    case 'expired':
      return translate(
        'bots.discord.errors.replaced',
        'Discord sign-in didn’t finish. A newer sign-in may have replaced it. Start again.'
      )
    case 'wrong_account':
      return translate(
        'bots.discord.errors.wrongAccount',
        'This sign-in was started from another Orca account. Link Discord again from this one.'
      )
    case 'rate_limited':
      return translate(
        'bots.discord.errors.rateLimited',
        'Too many tries. Wait a minute, then try again.'
      )
    case 'discord_unavailable':
      return translate('bots.discord.errors.unavailable', 'Discord did not answer. Try again.')
    case 'signed_out':
      return translate('bots.discord.errors.signedOut', 'Sign in to Orca Cloud to connect Discord.')
    case 'cloud_unreachable':
      return translate(
        'bots.discord.errors.unreachable',
        'Orca Cloud could not be reached. Check your connection and try again.'
      )
    default:
      return translate('bots.errors.generic', 'Something went wrong. Try again.')
  }
}

/** "How to ask" on Discord; render it with BotHowToAsk. */
export function discordHowToAsk(bot: Pick<Bot, 'folder'>): string {
  return translate(
    'bots.discord.howToAsk',
    'Mention <code>@Orca</code> in a channel to start a thread, or <code>@Orca {{handle}}</code> to pick this one directly. Follow up inside the thread to continue.',
    { handle: bot.folder, ...HOW_TO_ASK_ESCAPED }
  )
}

/** Example named mention for Discord. */
export function discordMention(bot: Pick<Bot, 'folder'>): string {
  return `${brandName('@Orca')} ${bot.folder}`
}
