// Who can ask's lists for Discord, Telegram and Feishu/Lark, as the desktop's use-*-who-can-ask build them.
import {
  botDiscordServers,
  botLarkApps,
  botLarkServiceName,
  botWeComBots,
  botMembersFrom,
  botPluginAccounts,
  botTelegramBots,
  botTelegramHandle,
  discordMembersOf,
  larkMembersOf
} from '#shared/bot-types'
import {
  discordPeopleFound,
  larkPeopleFound,
  telegramPeopleFound,
  type BotPeopleFound
} from '#shared/bots/access/bot-people-found'
import type { BotSlackResult } from '#shared/connector-bot-slack-contract'
import { CONNECTOR_CLIENT_LIMITS } from '#shared/connectors/connector-cloud-contract'
import type { Translate } from '../../i18n/mobile-i18n'
import { hostReadClient } from '../../query/host-read-client'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  discordPeopleRead,
  larkPeopleRead,
  pluginPeopleRead,
  telegramPeopleRead,
  wecomPeopleRead
} from './bot-connector-people-operations'
import { HOST_OFFLINE, slackCall } from './bot-slack-operations'
import type { PhoneBot } from '../core/host-bots-operations'
import type { WhoCanAskConnector } from './who-can-ask-connectors'

export function searchError(code: string, service: string, hostName: string, t: Translate): string {
  switch (code) {
    case HOST_OFFLINE:
      return t('bots.items.write.offline', '{{host}} is offline.', { host: hostName })
    case 'signed_out':
      return t(
        'bots.host.errors.signedOut',
        'Sign {{host}} in to Orca Cloud to connect {{service}}.',
        { host: hostName, service }
      )
    case 'rate_limited':
      return t('bots.slack.errors.rateLimited', 'Too many tries. Wait a minute, then try again.')
    default:
      return t('bots.errors.generic', 'Something went wrong. Try again.')
  }
}

export type ChatAppReads = {
  /** The bot's computer finds people for these (BOTS_CHAT_APP_PEOPLE_RUNTIME_CAPABILITY). */
  canFind: boolean
  /** The owner's own Discord accounts, never offered. */
  discordOwnerIds: readonly string[]
}

const found = async <T>(
  read: Promise<BotSlackResult<T>>,
  as: (value: T) => BotPeopleFound
): Promise<BotSlackResult<BotPeopleFound>> => {
  const answer = await read
  return answer.ok ? { ok: true, value: as(answer.value) } : answer
}

export function chatAppConnectors({
  client,
  bot,
  hostName,
  t,
  titled,
  canFind,
  discordOwnerIds
}: ChatAppReads & {
  client: RpcClient | null
  bot: PhoneBot
  hostName: string
  t: Translate
  titled: (service: string, place: string | null) => string
}): Record<'discord' | 'telegram' | 'lark' | 'wecom' | 'plugin', WhoCanAskConnector[]> {
  const find = (search: (client: RpcClient, query: string) => ReturnType<typeof found>) => ({
    search: client && canFind ? (query: string) => search(client, query) : null,
    ...(canFind ? {} : { needsUpdate: true as const }),
    checking: false,
    notYet: '',
    max: CONNECTOR_CLIENT_LIMITS.maxBotWorkspaceMembers
  })
  const empty = (detail: string) => ({
    title: t('bots.whoCanAsk.noneYet', 'No one else to add yet'),
    detail
  })
  const name = bot.name
  return {
    discord: botDiscordServers(bot).map(({ guildId, guildName }): WhoCanAskConnector => {
      const server = guildName || guildId
      const hint = t(
        'bots.discord.whoCanAsk.emptyHint',
        'Ask them to mention @Orca in {{server}} first.',
        { server }
      )
      return {
        key: `discord:${guildId}`,
        kind: 'discord',
        title: titled('Discord', server),
        workspace: server,
        listed: discordMembersOf(bot.members, guildId),
        stamp: { source: 'discord', workspaceId: guildId },
        ...find((host, query) =>
          found(
            slackCall(
              () => discordPeopleRead.request(hostReadClient(host), { guildId, query }),
              discordPeopleRead.interpret
            ),
            (value) => discordPeopleFound(guildId, value)
          )
        ),
        errorMessage: (code) => searchError(code, 'Discord', hostName, t),
        searchPlaceholder: t('bots.discord.whoCanAsk.search', 'Search roles or people'),
        rolesHeading: t('bots.discord.whoCanAsk.rolesHeading', 'Discord roles'),
        peopleHeading: t('bots.discord.whoCanAsk.peopleIn', 'Seen in {{server}}', { server }),
        noMatch: (query) => ({
          title: t('bots.discord.whoCanAsk.noMatch', 'No role or person matching “{{query}}”', {
            query
          }),
          detail: hint
        }),
        emptyHint: empty(hint),
        ownerIds: discordOwnerIds
      }
    }),
    telegram: botTelegramBots(bot).map((link): WhoCanAskConnector => {
      const { telegramBotId, ownerTelegramUserId } = link
      const handle = botTelegramHandle(link)
      const hint = t('bots.telegram.whoCanAsk.emptyHint', 'Ask them to message {{handle}} first.', {
        handle
      })
      return {
        key: `telegram:${telegramBotId}`,
        kind: 'telegram',
        title: titled('Telegram', handle),
        workspace: handle,
        listed: botMembersFrom(bot.members, 'telegram').filter(
          (member) => member.workspaceId === telegramBotId
        ),
        stamp: { source: 'telegram', workspaceId: telegramBotId },
        ...find((host, query) =>
          found(
            slackCall(
              () =>
                telegramPeopleRead.request(hostReadClient(host), {
                  telegramBotId,
                  query,
                  apps: true
                }),
              telegramPeopleRead.interpret
            ),
            telegramPeopleFound
          )
        ),
        errorMessage: (code) => searchError(code, 'Telegram', hostName, t),
        searchPlaceholder: t('bots.telegram.whoCanAsk.search', 'Search people in Telegram'),
        peopleHeading: t('bots.telegram.whoCanAsk.heading', 'People in Telegram'),
        noMatch: (query) => ({
          title: t('bots.telegram.whoCanAsk.noMatch', 'No person matching “{{query}}”', { query }),
          detail: hint
        }),
        emptyHint: empty(hint),
        ownerIds: ownerTelegramUserId ? [ownerTelegramUserId] : []
      }
    }),
    lark: botLarkApps(bot).map((app): WhoCanAskConnector => {
      const { appId, ownerOpenId } = app
      const service = botLarkServiceName(app)
      const org = app.tenantName || service
      const hint = t(
        'bots.lark.whoCanAsk.emptyHint',
        'Add {{name}} to a {{service}} group, or ask them to message it first.',
        { name, service }
      )
      return {
        key: `lark:${appId}`,
        kind: 'lark',
        service,
        title: titled(service, app.tenantName || null),
        workspace: app.tenantName || null,
        listed: larkMembersOf(bot.members, appId),
        stamp: { source: 'lark', workspaceId: appId },
        ...find((host, query) =>
          found(
            slackCall(
              () => larkPeopleRead.request(hostReadClient(host), { appId, query }),
              larkPeopleRead.interpret
            ),
            larkPeopleFound
          )
        ),
        errorMessage: (code) => searchError(code, service, hostName, t),
        searchPlaceholder: t(
          'bots.lark.whoCanAsk.searchInWithGroups',
          'Search groups or people in {{org}}',
          { org }
        ),
        groupsHeading: t('bots.lark.whoCanAsk.groupsHeading', '{{service}} groups', { service }),
        peopleHeading: t('bots.lark.whoCanAsk.peopleIn', 'People in {{org}}', { org }),
        noMatch: (query) => ({
          title: t(
            'bots.lark.whoCanAsk.noMatchWithGroups',
            'No group or person matching “{{query}}”',
            { query }
          ),
          detail: hint
        }),
        emptyHint: empty(hint),
        ownerIds: ownerOpenId ? [ownerOpenId] : []
      }
    }),
    wecom: botWeComBots(bot).map((link): WhoCanAskConnector => {
      const wid = link.wecomBotId
      const service = t('bots.wecom.serviceName', 'WeCom')
      return {
        key: `wecom:${wid}`,
        kind: 'wecom',
        title: titled(service, link.botName || null),
        workspace: link.botName || null,
        listed: botMembersFrom(bot.members, 'wecom').filter((m) => m.workspaceId === wid),
        stamp: { source: 'wecom', workspaceId: wid },
        ...find((host, query) =>
          found(
            slackCall(
              () => wecomPeopleRead.request(hostReadClient(host), { botWid: wid, query }),
              wecomPeopleRead.interpret
            ),
            (value) => ({
              members: [
                ...(value.people ?? []).map((person) => ({
                  id: person.userId,
                  name: person.name || person.userId,
                  handle: person.userId
                })),
                ...(value.groups ?? []).map((group) => ({
                  id: group.chatId,
                  name: group.name || group.chatId,
                  group: true as const
                }))
              ],
              complete: true
            })
          )
        ),
        errorMessage: (code) => searchError(code, service, hostName, t),
        searchPlaceholder: t('bots.wecom.whoCanAsk.search', 'Search WeCom people or user IDs'),
        peopleHeading: t('bots.wecom.whoCanAsk.heading', 'People in WeCom'),
        groupsHeading: t('bots.wecom.whoCanAsk.groupsHeading', 'WeCom groups'),
        noMatch: (query) => ({
          title: t('bots.wecom.whoCanAsk.noMatch', 'No person matching “{{query}}”', { query }),
          detail: t(
            'bots.wecom.whoCanAsk.noMatchDetail',
            'People {{name}} has seen in WeCom appear here. Ask them to send a message to the bot first.',
            { name }
          )
        }),
        emptyHint: empty(
          t('bots.wecom.whoCanAsk.emptyHint', 'Ask them to send a message to the WeCom bot first.')
        ),
        ownerIds: link.ownerWeComUserId ? [link.ownerWeComUserId] : []
      }
    }),
    plugin: botPluginAccounts(bot).map((account): WhoCanAskConnector => {
      const { id, appName } = account
      const notYet = t(
        'bots.pluginChat.whoCanAsk.notYet',
        'People can be added here once they have written to {{name}} in {{app}}.',
        { name: account.name ?? name, app: appName }
      )
      return {
        key: `plugin:${id}`,
        kind: 'plugin',
        service: appName,
        title: titled(appName, account.name ?? null),
        workspace: account.name ?? null,
        listed: botMembersFrom(bot.members, 'plugin').filter((member) => member.workspaceId === id),
        stamp: { source: 'plugin', workspaceId: id },
        ...find((host, query) =>
          found(
            slackCall(
              () =>
                pluginPeopleRead.request(hostReadClient(host), {
                  botId: bot.id,
                  accountId: id,
                  query
                }),
              pluginPeopleRead.interpret
            ),
            telegramPeopleFound
          )
        ),
        errorMessage: (code) => searchError(code, appName, hostName, t),
        searchPlaceholder: t('bots.whoCanAsk.searchIn', 'Search people in {{workspace}}', {
          workspace: appName
        }),
        peopleHeading: t('bots.whoCanAsk.peopleIn', 'People in {{workspace}}', {
          workspace: appName
        }),
        noMatch: (query) => ({
          title: t('bots.whoCanAsk.noOneNamed', 'No one named “{{query}}” in {{workspace}}', {
            query,
            workspace: appName
          }),
          detail: notYet
        }),
        emptyHint: empty(notYet),
        ownerIds: account.owner ? [account.owner.id] : []
      }
    })
  }
}
