import { removeWeComCard } from '../../../wecom/wecom-catalog'
import { changeConnection } from '../../../bots/bot-connector-mutations'
// Host RPC methods for WeCom: BotID + Secret setup, connection state, reconnect and disconnect.
import {
  BOT_WECOM_LINK_LIMIT,
  BOT_WECOM_OFF,
  type ConnectorWeComBotStatus,
  type ConnectorWeComResult,
  type ConnectorWeComState
} from '../../../../shared/connector-bot-wecom-contract'
import { botWeComBots } from '../../../../shared/bot-types'
import {
  BotWeComBot,
  BotWeComConnect
} from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { createLocalConnectorRpc } from '../../../connector-cloud/local-connector-host-rpc'
import { BOT_MAX_CONNECTOR_WORKSPACES } from '../../../../shared/bots/bot-record-schemas'
import {
  WeComCredentialStore,
  type WeComBotCredential
} from '../../../wecom/wecom-credential-store'
import type { WeComHostService } from '../../../wecom/wecom-host-service'
import { weComConnectorOn } from '../../../wecom/wecom-switch'
import type { RpcContext } from '../core'
import { defineMethod } from '../core'

const ok = <T>(value: T): ConnectorWeComResult<T> => ({ ok: true, value })
const fail = <T>(error: string): ConnectorWeComResult<T> => ({ ok: false, error })

const weComRpc = createLocalConnectorRpc<RpcContext, WeComHostService, WeComBotCredential>({
  offError: BOT_WECOM_OFF,
  isEnabled: weComConnectorOn,
  getHost: (ctx) => ctx.runtime.wecomHost,
  getLifecycle: (ctx) => ctx.runtime.wecomHostLifecycle,
  overwriteCredentials: async () => {
    throw new Error('wecom_credentials_unreadable')
  }
})

/** What a client may see of a saved connection: never the Secret. */
function toWeComStatus(credential: WeComBotCredential): ConnectorWeComBotStatus {
  return {
    wecomBotId: credential.wecomBotId,
    botId: credential.botId,
    ...(credential.botName ? { botName: credential.botName } : {}),
    ...(credential.ownerWecomUserId ? { ownerWecomUserId: credential.ownerWecomUserId } : {}),
    ...(credential.ownerName ? { ownerName: credential.ownerName } : {}),
    connectionState: 'disconnected'
  }
}

export const BOT_WECOM_METHODS = [
  defineMethod({
    name: 'bots.wecom.state',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: null,
    handler: (_params, ctx): Promise<ConnectorWeComResult<ConnectorWeComState>> =>
      weComRpc.readState(ctx, async (host) => ({ bots: await host.listBotStates() }), { bots: [] })
  }),
  defineMethod({
    name: 'bots.wecom.connect',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotWeComConnect,
    handler: ({ botId, wecomBotId, secret, replaceWecomBotId }, ctx) =>
      weComRpc.withHost(ctx, (host) =>
        changeConnection(botId, wecomBotId, async () => {
          const linked = ctx.runtime.bots.list()
          const target = linked.find((bot) => bot.id === botId)
          if (!target) {
            return fail('bot_not_found')
          }
          if (replaceWecomBotId && replaceWecomBotId !== wecomBotId) {
            return fail('wecom_bot_id_mismatch')
          }
          // One BotID has one long connection: two Orca bots holding it would fight for the socket.
          if (
            linked.some(
              (bot) =>
                bot.id !== botId &&
                botWeComBots(bot).some((entry) => entry.wecomBotId === wecomBotId)
            )
          ) {
            return fail('wecom_bot_already_linked')
          }
          const saved = botWeComBots(target)
          if (
            !saved.some((entry) => entry.wecomBotId === wecomBotId) &&
            saved.length >= BOT_MAX_CONNECTOR_WORKSPACES
          ) {
            return fail(BOT_WECOM_LINK_LIMIT)
          }
          const previous = saved.find((entry) => entry.wecomBotId === wecomBotId)
          // Re-saving a binding rotates its Secret; it never un-pairs the owner WeCom already confirmed.
          const stored = await host.credentialStore.getBot(wecomBotId)
          if (stored && stored.botId !== botId) {
            return fail('wecom_bot_already_linked')
          }
          const confirmedOwner = stored?.ownerWecomUserId
          const confirmedOwnerName = stored?.ownerName ?? previous?.ownerName
          const credential: WeComBotCredential = {
            wecomBotId,
            secret,
            installationId: stored?.installationId,
            botId,
            ...(confirmedOwner ? { ownerWecomUserId: confirmedOwner } : {}),
            ...(confirmedOwnerName ? { ownerName: confirmedOwnerName } : {}),
            ...(stored?.botName || previous?.botName
              ? { botName: stored?.botName ?? previous?.botName }
              : {}),
            updatedAt: new Date().toISOString()
          }
          let staged = false
          try {
            if (!stored && !previous) {
              await host.credentialStore.stageSetup(botId, wecomBotId)
              staged = true
            }
            await ctx.runtime.bots.update(
              botId,
              (bot) => ({
                ...(!confirmedOwner
                  ? {
                      members: bot.members.filter(
                        (m) => m.source !== 'wecom' || m.workspaceId !== wecomBotId
                      )
                    }
                  : {}),
                wecomBots: [
                  ...(bot.wecomBots ?? []).filter((entry) => entry.wecomBotId !== wecomBotId),
                  {
                    wecomBotId,
                    ...(previous?.botName ? { botName: previous.botName } : {}),
                    ...(confirmedOwner ? { ownerWecomUserId: confirmedOwner } : {}),
                    ...(confirmedOwner && confirmedOwnerName
                      ? { ownerName: confirmedOwnerName }
                      : {})
                  }
                ]
              }),
              { durable: staged }
            )
            // The encrypted record alone can start a socket on restart. Publish it only after the card.
            const stillLinked = () =>
              ctx.runtime.bots
                .list()
                .some(
                  (bot) =>
                    bot.id === botId &&
                    botWeComBots(bot).some((entry) => entry.wecomBotId === wecomBotId)
                )
            if (!stillLinked()) {
              throw new Error('bot_not_found')
            }
            const savedCredential = await host.credentialStore.saveBot(credential, {
              finishSetup: staged
            })
            staged = false
            if (!stillLinked()) {
              await host.credentialStore.deleteBot(wecomBotId, savedCredential.installationId)
              return fail('bot_not_found')
            }
            if (!host.connectBot(savedCredential)) {
              return fail('wecom_saved_not_started')
            }
            const status = (await host.listBotStates(botId)).find(
              (entry) => entry.wecomBotId === wecomBotId
            )
            return ok({ bot: status ?? toWeComStatus(savedCredential) })
          } catch (error) {
            if (staged) {
              try {
                if (
                  ctx.runtime.bots
                    .list()
                    .some(
                      (bot) =>
                        bot.id === botId &&
                        botWeComBots(bot).some((entry) => entry.wecomBotId === wecomBotId)
                    )
                ) {
                  await removeWeComCard(ctx.runtime, botId, wecomBotId)
                }
                await host.credentialStore.finishUnlink(botId, wecomBotId)
              } catch {
                console.warn('[wecom] interrupted setup will be cleaned up on startup')
              }
            }
            return fail(error instanceof Error ? error.message : 'connect_failed')
          }
        })
      )
  }),
  defineMethod({
    name: 'bots.wecom.reconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotWeComBot,
    handler: ({ botId, wecomBotId }, ctx) =>
      weComRpc.withHost(ctx, (host) =>
        changeConnection(botId, wecomBotId, async () => {
          if ((await host.credentialStore.getBot(wecomBotId))?.botId !== botId) {
            return fail('wecom_bot_not_found')
          }
          const reconnected = await host.reconnectBot(wecomBotId)
          return reconnected ? ok(undefined) : fail('wecom_bot_not_found')
        })
      )
  }),
  defineMethod({
    name: 'bots.wecom.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotWeComBot,
    handler: ({ botId, wecomBotId }, ctx) =>
      changeConnection(botId, wecomBotId, async () => {
        const host = ctx.runtime.wecomHost
        const lifecycle = ctx.runtime.wecomHostLifecycle
        const store =
          host?.credentialStore ??
          (lifecycle ? new WeComCredentialStore(lifecycle.credentialFilePath()) : null)
        if (!store) {
          return fail('wecom_host_unavailable')
        }
        // Removing a registration never requires starting a socket, even when the connector is off.
        try {
          if (!(await store.beginUnlink(botId, wecomBotId))) {
            return fail('wecom_bot_not_found')
          }
          const active = ctx.runtime.wecomHost ?? lifecycle?.currentService?.()
          await active?.disconnectBot(wecomBotId)
        } catch {
          return fail('wecom_disconnect_failed')
        }
        try {
          await removeWeComCard(ctx.runtime, botId, wecomBotId)
          await store.finishUnlink(botId, wecomBotId)
        } catch {
          return fail('wecom_catalog_update_failed')
        }
        return ok(undefined)
      })
  })
]
