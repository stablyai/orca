// A bot automation run's result for a Discord channel: whether it may post there now, and where.
import type { Bot } from '../../shared/bot-types'
import { CONNECTOR_CLOUD_DISCORD_FEATURE } from '../../shared/connector-cloud-features'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  discordResultsAvailability,
  discordResultsChannelOfPlace,
  discordResultsRef,
  type DiscordResultsAvailability,
  type DiscordResultsPlace
} from '../../shared/bots/bot-discord-results-place'

const COPY = {
  off: "Not posted to Discord: this computer's Orca Cloud doesn't post in Discord yet.",
  unavailable: {
    no_discord: (bot: string) =>
      `Not posted to Discord: ${bot} has no Discord bot now. Pick another place for its results.`,
    left_server: (bot: string) =>
      `Not posted to Discord: ${bot} is no longer in that server. Pick another place for its results.`,
    channel_not_allowed: (bot: string) =>
      `Not posted to Discord: ${bot} no longer answers in that channel. Pick another place for its results.`
  } satisfies Record<Exclude<DiscordResultsAvailability, 'available'>, (bot: string) => string>
}

/** The ref a Discord result posts to: always the one its channel makes. */
export function discordPostRef(place: DiscordResultsPlace): string | undefined {
  const channel = discordResultsChannelOfPlace(place)
  return channel ? discordResultsRef(channel) : undefined
}

/** Why a Discord result can't post now: the cloud doesn't post there, or the bot's record no longer
 *  lets it (its Discord bot removed, the server left, or the channel out of its limits). The cloud
 *  checks the same again before it posts. Null when it may post. */
export function discordNotPosted(
  cloudTakesDiscord: boolean,
  bot: Pick<Bot, 'name' | 'discord'>,
  place: DiscordResultsPlace
): string | null {
  if (!cloudTakesDiscord) {
    return COPY.off
  }
  const channel = discordResultsChannelOfPlace(place)
  const availability = channel ? discordResultsAvailability(bot, channel) : 'left_server'
  return availability === 'available' ? null : COPY.unavailable[availability](bot.name)
}

/** This host's Orca Cloud posts in Discord: it lists the `discord` feature. */
export const takesDiscord = (runtime: Pick<OrcaRuntimeService, 'getConnectorCloud'>): boolean =>
  runtime.getConnectorCloud()?.cloudFeatures()?.has(CONNECTOR_CLOUD_DISCORD_FEATURE) ?? false
