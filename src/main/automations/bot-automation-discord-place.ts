// A bot automation's Discord results place, as the host saves it: a channel of a server the bot's own
// Discord bot is in, one that server's channel limits allow, by its ref and the name people read.
import type { AutomationBotResultsTo } from '../../shared/automation-bot-target'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorBotDiscordGuildResponse } from '../../shared/connector-bot-discord-contract'
import {
  discordResultsAvailability,
  discordResultsChannelOfPlace,
  discordResultsGuild,
  discordResultsLabel,
  discordResultsRef,
  type DiscordResultsAvailability,
  type DiscordResultsPlace
} from '../../shared/bots/bot-discord-results-place'

/** The server's channels as the cloud reads them now; null when it couldn't say. */
export type DiscordChannelsLookup = (
  botId: string,
  guildId: string
) => Promise<ConnectorBotDiscordGuildResponse['channels'] | null>

// Results are plain messages: a forum channel takes only new posts, so it can't take them.
const POSTABLE_KINDS: ReadonlySet<string> = new Set(['text', 'announcement'])

const COPY = {
  notAChannel: (value: string) =>
    `Results go to a Discord channel by its link (discord.com/channels/<server>/<channel>), not "${value}".`,
  unavailable: {
    no_discord: (bot: string) => `${bot} has no Discord bot. Set up Discord on its page first.`,
    left_server: (bot: string) => `${bot} isn't in that Discord server.`,
    channel_not_allowed: (bot: string) =>
      `${bot} doesn't answer in that channel. Add it under "Channels it answers in" on its Discord page first.`
  } satisfies Record<Exclude<DiscordResultsAvailability, 'available'>, (bot: string) => string>,
  lookupFailed:
    "Orca Cloud couldn't read that Discord server's channels. Try again once it's connected.",
  notFound: (bot: string) => `${bot} can't see that channel in Discord.`,
  forum: 'A forum channel takes only new posts. Pick a text or announcement channel.'
}

function isDiscordPlace(
  resultsTo: AutomationBotResultsTo | undefined
): resultsTo is DiscordResultsPlace {
  return typeof resultsTo === 'object' && 'discordChannel' in resultsTo
}

/**
 * The Discord place as saved: { discordChannel: <channel id>, ref, label }. Anything else passes
 * unchanged. The saved place is kept as it is when the edit names it again; a new one is refused
 * unless the bot is in its server, the server's limits allow it, and the cloud can see it.
 */
export async function withDiscordResultsPlace(
  bot: Pick<Bot, 'id' | 'name' | 'discord'>,
  next: AutomationBotResultsTo | undefined,
  saved: AutomationBotResultsTo | undefined,
  channelsOf: DiscordChannelsLookup
): Promise<AutomationBotResultsTo | undefined> {
  if (!isDiscordPlace(next)) {
    return next
  }
  const channel = discordResultsChannelOfPlace(next)
  if (!channel) {
    throw new Error(COPY.notAChannel(next.discordChannel))
  }
  const ref = discordResultsRef(channel)
  const availability = discordResultsAvailability(bot, channel)
  if (availability !== 'available') {
    throw new Error(COPY.unavailable[availability](bot.name))
  }
  if (isDiscordPlace(saved) && saved.ref === ref) {
    return saved
  }
  const guild = discordResultsGuild(bot, channel)
  const channels = await channelsOf(bot.id, channel.guildId).catch(() => null)
  if (!channels) {
    throw new Error(COPY.lookupFailed)
  }
  const found = channels.find((each) => each.id === channel.channelId)
  if (!found) {
    throw new Error(COPY.notFound(bot.name))
  }
  if (!POSTABLE_KINDS.has(found.kind)) {
    throw new Error(COPY.forum)
  }
  return {
    discordChannel: channel.channelId,
    ref,
    label: discordResultsLabel(guild?.guildName ?? channel.guildId, found.name)
  }
}
