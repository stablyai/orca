import { botPluginAccounts } from '#shared/bot-types'
import { SHARE_SCOPED } from '#shared/bots/sharing/bot-share-rpc-methods'
import {
  BOT_PLUGIN_OFF,
  type ConnectorPluginClaim,
  type ConnectorPluginRefusal,
  type ConnectorPluginState
} from '#shared/connector-bot-plugin-contract'
import type { ConnectorTelegramPeopleResult } from '#shared/connector-bot-telegram-contract'
import {
  isLocalConnectorHostFailureReason,
  LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
} from '#shared/connectors/local-connector-host-contract'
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
import { MEMBER_FILTERED } from '../../../callers/rpc-method-callers'
import { defineMethod, type RpcContext } from '../../../core'

const TEAMMATE = {
  phone: 'refused',
  teammate: { class: 'scoped', hostWindow: 'none', member: false }
} as const

const pluginRpc = createLocalConnectorRpc<RpcContext, ChatAppConnectionKeeper, null>({
  offError: BOT_PLUGIN_OFF,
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
    callers: {
      phone: 'refused',
      teammate: MEMBER_FILTERED
    },
    params: null,
    handler: async (_params, ctx) => {
      const read = await pluginRpc.readState(ctx, (host) => host.accounts(), [])
      const failure = read.ok ? undefined : read.error
      if (failure !== undefined && !isLocalConnectorHostFailureReason(failure)) {
        return { ok: false as const, error: failure }
      }
      // Lazy, so that no plugin code loads with the connectors.
      const { listChatApps } = await import('../../../../../plugins/chat-apps/chat-app-plugin-slot')
      const apps = listChatApps()
      const value: ConnectorPluginState = read.ok
        ? { apps, accounts: read.value }
        : { apps, accounts: [], failure }
      return viewedAnswer({ ok: true, value }, botShareScopedView(ctx)?.['bots.plugin.state'])
    }
  }),
  defineMethod({
    name: 'bots.plugin.connect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: TEAMMATE,
    params: BotPluginConnect,
    handler: ({ accountId, replaceUnreadable, ...input }, ctx) =>
      pluginRpc.withSetupHost<ConnectorPluginClaim | ConnectorPluginRefusal>(
        ctx,
        async (running, recovery) => {
          if (!running && !replaceUnreadable) {
            return { ok: false, error: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE }
          }
          const lifecycle = ctx.runtime.parts.bots.chatAppHostLifecycle
          // Another copy of Orca may still read the old logins, so a wrong one must not cost them.
          const refused = running ? null : await lifecycle!.checkLogin(input, accountId)
          if (refused) {
            return { ok: true, value: refused }
          }
          const host = running ?? (await recovery!.overwriteAndStart(null))
          return { ok: true, value: await host.connectListed(input, accountId) }
        }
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
    handler: ({ botId, accountId }, ctx) =>
      pluginRpc.withHost(ctx, async (host) => {
        try {
          await host.disconnectListed(botId, accountId)
        } catch (error) {
          console.warn('[chat-apps] could not remove an account', error)
          return { ok: false, error: 'The login could not be deleted. Try again.' }
        }
        // Its people go with it. Here too, for an account whose login is gone already.
        await ctx.runtime.parts.bots.records.update(botId, (bot) => ({
          pluginAccounts: botPluginAccounts(bot).filter(({ id }) => id !== accountId)
        }))
        return { ok: true, value: undefined }
      })
  }),
  defineMethod({
    name: 'bots.plugin.people',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: BotPluginPeople,
    handler: ({ botId, accountId, query }, ctx) =>
      pluginRpc.withHost<ConnectorTelegramPeopleResult>(ctx, async (host) => {
        const wanted = query.trim().toLowerCase()
        const people = (await host.people(botId, accountId))
          .map(({ id, name, bot }) => ({
            userId: id,
            name: name || id,
            ...(bot ? { app: true as const } : {})
          }))
          .filter((person) =>
            [person.name, person.userId].some((text) => text.toLowerCase().includes(wanted))
          )
        return { ok: true, value: { people } }
      })
  })
]
