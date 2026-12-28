import { botPluginAccounts } from '#shared/bot-types'
import { SHARE_SCOPED } from '#shared/bots/sharing/bot-share-rpc-methods'
import {
  BOT_PLUGIN_OFF,
  type ConnectorPluginClaim,
  type ConnectorPluginRefusal,
  type ConnectorPluginState
} from '#shared/connector-bot-plugin-contract'
import type { ConnectorTelegramPeopleResult } from '#shared/connector-bot-telegram-contract'
import { isLocalConnectorHostFailureReason } from '#shared/connectors/local-connector-host-contract'
import { PLUGIN_CHAT_APPS_ENABLED } from '#shared/plugins/contributions/plugin-chat-app-contribution'
import {
  BotPluginAccountRef,
  BotPluginConnect,
  BotPluginPeople
} from '#shared/rpc-contract/bots-connector-setup-params'
import { botShareScopeOf } from '../../../../../bots/team-share/bot-share-chats'
import {
  botShareLocalConnectorAnswer,
  viewedAnswer
} from '../../../../../bots/team-share/bot-share-connector-views'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { createLocalConnectorRpc } from '../../../../../connector-cloud/local-connector-host-rpc'
import type { ChatAppConnectionKeeper } from '../../../../../plugins/chat-apps/chat-app-connection-keeper'
import { defineMethod, type RpcContext } from '../../../core'

const TEAMMATE = { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } } as const

const pluginRpc = createLocalConnectorRpc<RpcContext, ChatAppConnectionKeeper, null>({
  offError: BOT_PLUGIN_OFF,
  isEnabled: () => PLUGIN_CHAT_APPS_ENABLED,
  getHost: () => null,
  getLifecycle: (ctx) => ctx.runtime.parts.bots.chatAppHostLifecycle,
  isTeammate: (ctx) => botShareScopeOf(ctx) !== null,
  teammateAnswer: botShareLocalConnectorAnswer,
  overwriteCredentials: async (path) => {
    const { dropUnreadableChatAppAccounts } =
      await import('../../../../../plugins/chat-apps/chat-app-account-store')
    await dropUnreadableChatAppAccounts(path)
  }
})

export const BOT_PLUGIN_METHODS = [
  defineMethod({
    name: 'bots.plugin.state',
    permission: 'accounts-admin',
    share: SHARE_SCOPED,
    callers: { phone: 'refused', teammate: { class: 'filtered', hostWindow: 'none' } },
    params: null,
    handler: async (_params, ctx) => {
      const read = await pluginRpc.readState(ctx, (host) => host.accounts(), [])
      // Lazy, so that no plugin code loads with the connectors.
      const { listChatApps } = await import('../../../../../plugins/chat-apps/chat-app-plugin-slot')
      const apps = listChatApps()
      const answer: { ok: true; value: ConnectorPluginState } | { ok: false; error: string } =
        read.ok
          ? { ok: true, value: { apps, accounts: read.value } }
          : isLocalConnectorHostFailureReason(read.error)
            ? { ok: true, value: { apps, accounts: [], failure: read.error } }
            : read
      return viewedAnswer(answer, botShareScopedView(ctx)?.['bots.plugin.state'])
    }
  }),
  defineMethod({
    name: 'bots.plugin.connect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: TEAMMATE,
    params: BotPluginConnect,
    handler: ({ accountId, ...input }, ctx) =>
      pluginRpc.withSetupHost<ConnectorPluginClaim | ConnectorPluginRefusal>(
        ctx,
        async (host, recovery) => ({
          ok: true,
          value: await (host ?? (await recovery!.overwriteAndStart(null))).connectListed(
            input,
            accountId
          )
        })
      )
  }),
  defineMethod({
    name: 'bots.plugin.claimState',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: TEAMMATE,
    params: BotPluginAccountRef,
    handler: ({ botId, accountId }, ctx) =>
      pluginRpc.withHost<ConnectorPluginClaim | null>(ctx, async (host) => ({
        ok: true,
        value: host.claimState(botId, accountId)
      }))
  }),
  defineMethod({
    name: 'bots.plugin.retry',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: TEAMMATE,
    params: BotPluginAccountRef,
    handler: ({ botId, accountId }, ctx) =>
      pluginRpc.withHost(ctx, async (host) => {
        await host.retryListed(botId, accountId)
        return { ok: true, value: undefined }
      })
  }),
  defineMethod({
    name: 'bots.plugin.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: TEAMMATE,
    params: BotPluginAccountRef,
    handler: async ({ botId, accountId }, { runtime }) => {
      await runtime.parts.bots.chatAppHostLifecycle?.disconnect(botId, accountId)
      // Its people go with it. Here too, for an account whose login is gone already.
      await runtime.bots.update(botId, (bot) => ({
        pluginAccounts: botPluginAccounts(bot).filter(({ id }) => id !== accountId)
      }))
      return { ok: true as const, value: undefined }
    }
  }),
  defineMethod({
    name: 'bots.plugin.people',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: BotPluginPeople,
    handler: async ({ botId, accountId, query }, { runtime }) => {
      const met = (await runtime.parts.bots.chatAppHostLifecycle?.people(botId, accountId)) ?? []
      const wanted = query.trim().toLowerCase()
      const value: ConnectorTelegramPeopleResult = {
        people: met
          .map(({ id, name, bot }) => ({
            userId: id,
            name: name || id,
            ...(bot ? { app: true as const } : {})
          }))
          .filter((person) =>
            [person.name, person.userId].some((text) => text.toLowerCase().includes(wanted))
          )
      }
      return { ok: true as const, value }
    }
  })
]
