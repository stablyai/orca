import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'
import { notShared } from '../callers/rpc-method-share-decisions'
import { ownerOnly } from './bots/access/caller-gates'
import { botA2aService } from '../../../bots/a2a/bot-a2a-services'
import type { BotA2aStatus } from '#shared/bots/bot-a2a'
import {
  BotA2aTarget,
  BotA2aPublish,
  BotA2aClient,
  BotA2aRevoke
} from '#shared/rpc-contract/bots-a2a-params'

async function ownerService(botId: string, context: RpcContext) {
  ownerOnly(context, 'Only your owner manages A2A publishing, in Orca.')
  if (!context.runtime.parts.bots.records.list().some((bot) => bot.id === botId)) {
    throw new InvalidArgumentError('Bot not found')
  }
  return botA2aService(context.runtime)
}

export const BOT_A2A_METHODS = [
  defineMethod({
    name: 'bots.a2a.status',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotA2aTarget,
    handler: async ({ botId }, context): Promise<BotA2aStatus> => {
      const publication = (await ownerService(botId, context)).store.publication(botId)
      return {
        discoveryUrl: publication
          ? `${publication.baseUrl}/a2a/${botId}/.well-known/agent-card.json`
          : null,
        clients: publication?.clients.map(({ id, name }) => ({ id, name })) ?? []
      }
    }
  }),
  defineMethod({
    name: 'bots.a2a.publish',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotA2aPublish,
    handler: async ({ botId, baseUrl, description }, context) => {
      const service = await ownerService(botId, context)
      let url: URL
      try {
        url = new URL(baseUrl)
      } catch {
        throw new InvalidArgumentError('Enter the public HTTPS origin of this host')
      }
      if (
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname !== '/' ||
        (url.protocol !== 'https:' &&
          !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
      ) {
        throw new InvalidArgumentError(
          'Use an HTTPS origin, or HTTP loopback for local development'
        )
      }
      await service.store.publish(botId, url.origin, description)
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'bots.a2a.unpublish',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotA2aTarget,
    handler: async ({ botId }, context) => {
      await (await ownerService(botId, context)).store.unpublish(botId)
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'bots.a2a.createClient',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotA2aClient,
    handler: async ({ botId, name }, context) =>
      (await ownerService(botId, context)).store.createClient(botId, name)
  }),
  defineMethod({
    name: 'bots.a2a.revokeClient',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotA2aRevoke,
    handler: async ({ botId, clientId }, context) => {
      await (await ownerService(botId, context)).store.revokeClient(botId, clientId)
      return { ok: true }
    }
  })
]
