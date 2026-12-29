import type { Bot } from '../../../../../../shared/bot-types'
import {
  BotOfferKey,
  BotRemoteOfferReceipt,
  BotRemoteOfferReservation,
  BotRemoteOfferReserve,
  BotRemoteOfferSubmit
} from '../../../../../../shared/rpc-contract/bot-remote-offer-params'
import {
  botOfferCreateDigest,
  readBotOfferSource,
  reserveBotOffer,
  settleBotOffer
} from '../../../../../bots/requests/bot-remote-offer-journal'
import { botTemplateCreation } from '../../../../../bots/create/bot-template-create'
import { getPublishedHostDescriptor } from '../../../../hosts/platform-probe/host-descriptor'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { ownerOnly } from '../access/caller-gates'
import { sendOfferKickoff } from '../chats/bots-kickoff'
import { botShareCreateDeps } from '../sharing/share-create-deps'

async function offerHost(context: RpcContext, expected?: string) {
  const refusal = 'Only your owner accepts bot offers, in Orca.'
  if (!context.caller || context.plugin) {
    throw new InvalidArgumentError(refusal)
  }
  ownerOnly(context, refusal)
  const { runtime } = context
  const id =
    getPublishedHostDescriptor(runtime.parts.host.getRuntimeId())?.installationId ??
    (await runtime.parts.host.readStoreInstallationId())
  if (!id || (expected !== undefined && id !== expected)) {
    throw new InvalidArgumentError('This offer request names a different Orca installation.')
  }
  return id
}

const sendKickoff =
  ({ runtime }: RpcContext) =>
  (bot: Bot) =>
    sendOfferKickoff(runtime, bot)

export const BOT_REMOTE_OFFER_METHODS = [
  defineMethod({
    name: 'bots.offer.reserve',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotRemoteOfferReserve,
    handler: async ({ offer, destinationInstallationId, create }, context) => {
      const host = await offerHost(context)
      if (host === destinationInstallationId) {
        throw new InvalidArgumentError('Use bots.create to accept this offer on its own computer.')
      }
      const { runtime } = context
      const bots = runtime.parts.bots.records
      bots.assertEnabled()
      const digest = botOfferCreateDigest(create)
      return bots.offers.updateSource(
        offer.botId,
        (store) => reserveBotOffer(store, offer, host, destinationInstallationId, digest),
        () => runtime.parts.bots.notifyBotsChanged({ botIds: [offer.botId], kinds: ['bot'] })
      )
    }
  }),
  defineMethod({
    name: 'bots.offer.reservation',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotOfferKey,
    handler: async (offer, context) => {
      await offerHost(context)
      return context.runtime.parts.bots.records.offers.journal((store) =>
        readBotOfferSource(store, offer)
      )
    }
  }),
  defineMethod({
    name: 'bots.offer.settle',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotRemoteOfferReceipt,
    handler: async (receipt, context) => {
      await offerHost(context, receipt.reservation.sourceInstallationId)
      // The authenticated owner relays this receipt over their own connections to both hosts.
      const { runtime } = context
      const { botId } = receipt.reservation.offer
      return runtime.parts.bots.records.offers.updateSource(
        botId,
        (store) => settleBotOffer(store, receipt),
        () => runtime.parts.bots.notifyBotsChanged({ botIds: [botId], kinds: ['bot'] })
      )
    }
  }),
  defineMethod({
    name: 'bots.offer.create',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotRemoteOfferSubmit,
    handler: async ({ reservation, create }, context) => {
      await offerHost(context, reservation.destinationInstallationId)
      if (
        reservation.sourceInstallationId === reservation.destinationInstallationId ||
        botOfferCreateDigest(create) !== reservation.digest
      ) {
        throw new InvalidArgumentError('The bot details do not match the remote offer reservation.')
      }
      const { runtime } = context
      return runtime.parts.bots.records.offers.remote.create(
        reservation,
        (rollback) => {
          runtime.parts.bots.records.assertEnabled()
          const { fromTemplate, ...params } = create
          if (!fromTemplate) {
            return { create: params }
          }
          const template = botTemplateCreation(
            {
              ...botShareCreateDeps(runtime, true),
              bots: {
                discardUnfinished: async () => ({
                  deleted: (await rollback()).result.state === 'abandoned'
                })
              }
            },
            { ...params, fromTemplate }
          )
          return { create: template.params, origin: template.origin, install: template.finish }
        },
        sendKickoff(context)
      )
    }
  }),
  defineMethod({
    name: 'bots.offer.lookup',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotRemoteOfferReservation,
    handler: async (reservation, context) => {
      await offerHost(context, reservation.destinationInstallationId)
      return context.runtime.parts.bots.records.offers.remote.lookup(
        reservation,
        sendKickoff(context)
      )
    }
  }),
  defineMethod({
    name: 'bots.offer.abandon',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotRemoteOfferReservation,
    handler: async (reservation, context) => {
      await offerHost(context, reservation.destinationInstallationId)
      return context.runtime.parts.bots.records.offers.remote.abandon(reservation)
    }
  })
] as const
