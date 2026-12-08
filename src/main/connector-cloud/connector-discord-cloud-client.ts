// Discord connector cloud routes for the signed-in Orca account.
import { z } from 'zod'
import {
  BOT_DISCORD_GUILD_IN_USE,
  BOT_DISCORD_OFF,
  ConnectorDiscordDisconnectResponse,
  ConnectorDiscordGuildsResponse,
  ConnectorDiscordInstallResponse,
  ConnectorDiscordJoinGuildResponse,
  ConnectorDiscordPeopleResponse,
  ConnectorDiscordState,
  DISCORD_WORKSPACE
} from '../../shared/connector-bot-discord-contract'
import { CONNECTOR_PATHS } from '../../shared/connectors/connector-cloud-contract'
import { offAnswer } from './bots-cloud-answer'
import type { ConnectorCloud } from './connector-cloud'

export const discordCloudAnswer = offAnswer(BOT_DISCORD_OFF)

export function discordCloudClient(cloud: Pick<ConnectorCloud, 'call'>) {
  const discordGuild = (guildId: string): string =>
    `${CONNECTOR_PATHS.discord}/guilds/${encodeURIComponent(guildId)}`
  return {
    discordState: async () =>
      discordCloudAnswer(
        await cloud.call(`${CONNECTOR_PATHS.discord}/state`, undefined, ConnectorDiscordState, {
          method: 'GET'
        })
      ),
    startDiscordInstall: async () =>
      discordCloudAnswer(
        await cloud.call(
          `${CONNECTOR_PATHS.discord}/install`,
          { v: 1 },
          ConnectorDiscordInstallResponse
        )
      ),
    discordGuilds: async () =>
      discordCloudAnswer(
        await cloud.call(
          `${CONNECTOR_PATHS.discord}/guilds`,
          undefined,
          ConnectorDiscordGuildsResponse,
          { method: 'GET' }
        )
      ),
    joinDiscordGuild: async (guildId: string) =>
      discordCloudAnswer(
        await cloud.call(
          `${discordGuild(guildId)}/join`,
          { v: 1 },
          ConnectorDiscordJoinGuildResponse
        )
      ),
    discordPeople: async (guildId: string, query: string) =>
      discordCloudAnswer(
        await cloud.call(
          `${discordGuild(guildId)}/people?q=${encodeURIComponent(query)}`,
          undefined,
          ConnectorDiscordPeopleResponse,
          { method: 'GET' }
        )
      ),
    setDiscordDefaultBot: async (
      botId: string | null,
      options: { guildId?: string; userId?: string } = {}
    ) =>
      discordCloudAnswer(
        await cloud.call(
          options.guildId
            ? `${discordGuild(options.guildId)}/default-bot`
            : `${CONNECTOR_PATHS.discord}/default-bot`,
          options.userId ? { v: 1, botId, userId: options.userId } : { v: 1, botId },
          z.undefined(),
          { method: 'PUT' }
        )
      ),
    disconnectDiscordGuild: async (guildId: string) => {
      const res = await cloud.call(
        discordGuild(guildId),
        undefined,
        ConnectorDiscordDisconnectResponse,
        { method: 'DELETE' }
      )
      // Match strictly on HTTP 409, never the response body's error string.
      return !res.ok && res.status === 409
        ? { ok: false as const, error: BOT_DISCORD_GUILD_IN_USE }
        : discordCloudAnswer(res)
    },
    unlinkDiscord: async (userId: string) => {
      const res = await cloud.call(
        `${CONNECTOR_PATHS.links}/${['discord', DISCORD_WORKSPACE, userId].map(encodeURIComponent).join('/')}`,
        undefined,
        z.undefined(),
        { method: 'DELETE' }
      )
      // Already unlinked (404 not_linked) is idempotent, matching Linear and GitHub unlink routes.
      return !res.ok && res.status === 404 && res.error === 'not_linked'
        ? { ok: true as const, value: undefined }
        : discordCloudAnswer(res)
    }
  }
}
