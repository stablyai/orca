import { SHARE_SCOPED } from '#shared/bots/sharing/bot-share-rpc-methods'
import { botShareScopeOf } from '../../../../../bots/team-share/bot-share-chats'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { viewedAnswer } from '../../../../../bots/team-share/bot-share-connector-views'
import {
  BotDiscordDefaultBot,
  BotDiscordGuild,
  BotDiscordPeople,
  BotDiscordState,
  BotDiscordUnlink
} from '#shared/rpc-contract/bots-connector-setup-params'
import { defineMethod } from '../../../core'
import { withHostCloudClient } from './bots-slack'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_FILTERED } from '../../../callers/rpc-method-callers'

export const BOT_DISCORD_METHODS = [
  defineMethod({
    name: 'bots.discord.state',
    permission: 'accounts-admin',
    share: SHARE_SCOPED,
    // Gated on bots.chat-app-people.v1; older hosts refuse it here.
    callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
    params: BotDiscordState,
    // A teammate only looks: never moves the owner's bot.
    handler: async ({ botId }, context): Promise<RpcResultByMethod['bots.discord.state']> =>
      viewedAnswer(
        await withHostCloudClient(context, (client) =>
          client.discordState(botShareScopeOf(context) === null ? botId : undefined)
        ),
        botShareScopedView(context)?.['bots.discord.state']
      )
  }),
  defineMethod({
    name: 'bots.discord.install',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'accountWide' },
    params: null,
    handler: async (_params, context): Promise<RpcResultByMethod['bots.discord.install']> =>
      withHostCloudClient(context, (client) => client.startDiscordInstall())
  }),
  defineMethod({
    name: 'bots.discord.guilds',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'accountWide' },
    params: null,
    handler: async (_params, context): Promise<RpcResultByMethod['bots.discord.guilds']> =>
      withHostCloudClient(context, (client) => client.discordGuilds())
  }),
  defineMethod({
    name: 'bots.discord.join',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'accountWide' },
    params: BotDiscordGuild,
    handler: async ({ guildId }, context): Promise<RpcResultByMethod['bots.discord.join']> =>
      withHostCloudClient(context, (client) => client.joinDiscordGuild(guildId))
  }),
  defineMethod({
    name: 'bots.discord.people',
    permission: 'accounts-admin',
    share: 'not-shared',
    // Gated on bots.chat-app-people.v1; older hosts refuse it here.
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: BotDiscordPeople,
    handler: async (
      { guildId, query },
      context
    ): Promise<RpcResultByMethod['bots.discord.people']> =>
      withHostCloudClient(context, (client) => client.discordPeople(guildId, query))
  }),
  defineMethod({
    name: 'bots.discord.setDefaultBot',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'accountWide' },
    params: BotDiscordDefaultBot,
    handler: async (
      { botId, guildId, userId },
      context
    ): Promise<RpcResultByMethod['bots.discord.setDefaultBot']> =>
      withHostCloudClient(context, (client) =>
        client.setDiscordDefaultBot(botId, { guildId, userId })
      )
  }),
  defineMethod({
    name: 'bots.discord.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'accountWide' },
    params: BotDiscordGuild,
    handler: async ({ guildId }, context): Promise<RpcResultByMethod['bots.discord.disconnect']> =>
      withHostCloudClient(context, (client) => client.disconnectDiscordGuild(guildId))
  }),
  defineMethod({
    name: 'bots.discord.unlink',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'accountWide' },
    params: BotDiscordUnlink,
    handler: async ({ userId }, context): Promise<RpcResultByMethod['bots.discord.unlink']> =>
      withHostCloudClient(context, (client) => client.unlinkDiscord(userId))
  })
]
