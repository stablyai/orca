// RPC operations for accepting and recovering remote-destination bot-create offer cards from mobile.
import * as z from 'zod'
import type {
  BotOfferKey,
  BotOfferSourceState,
  BotRemoteOfferCreateParams,
  BotRemoteOfferReceipt,
  BotRemoteOfferReservation
} from '../../../../../../src/shared/rpc-contract/bot-remote-offer-params'
import type { BotCreateParams } from '../../../../../../src/shared/rpc-contract/bots-params'
import {
  bindDeferredRpcOperation,
  defineRpcOperation
} from '../../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'

const BotOfferKeySchema = z.object({
  botId: z.string().min(1),
  offerId: z.string().min(1)
})

const BotRemoteOfferReservationSchema: z.ZodType<BotRemoteOfferReservation> = z.object({
  offer: BotOfferKeySchema,
  destinationInstallationId: z.string().min(1),
  sourceInstallationId: z.string().min(1),
  attemptId: z.string().min(1),
  digest: z.string().min(1)
})

const BotRemoteOfferResultSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('abandoned') }),
  z.object({ state: z.enum(['created', 'deleted']), botId: z.string().min(1) })
])

const BotRemoteOfferReceiptSchema: z.ZodType<BotRemoteOfferReceipt> = z.object({
  reservation: BotRemoteOfferReservationSchema,
  result: BotRemoteOfferResultSchema
})

const BotOfferSourceResultSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('created'), botId: z.string().min(1) }),
  z.object({ state: z.literal('deleted'), botId: z.string().min(1) })
])

const BotOfferSourceStateSchema: z.ZodType<BotOfferSourceState> = z.object({
  reservation: BotRemoteOfferReservationSchema,
  result: BotOfferSourceResultSchema.optional()
})

export const botOfferReservationRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.offer.reservation',
    method: 'bots.offer.reservation',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-offer-reservation', BotOfferSourceStateSchema.nullable())
  })
)

export const botOfferReserve = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.offer.reserve',
    method: 'bots.offer.reserve',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-offer-reserved', BotOfferSourceStateSchema)
  })
)

export const botOfferCreateRemote = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.offer.create',
    method: 'bots.offer.create',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-offer-created', BotRemoteOfferReceiptSchema)
  })
)

export const botOfferSettle = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.offer.settle',
    method: 'bots.offer.settle',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-offer-settled', BotOfferSourceStateSchema.nullable())
  })
)

export const botOfferLookupRemote = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.offer.lookup',
    method: 'bots.offer.lookup',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-offer-lookup', BotRemoteOfferReceiptSchema.nullable())
  })
)

export const botOfferAbandonRemote = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.offer.abandon',
    method: 'bots.offer.abandon',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-offer-abandoned', BotRemoteOfferReceiptSchema)
  })
)

/** Whether a host refused a remote-offer RPC only because its mobile allowlist predates mobile remote offers. */
export function isMobileRemoteOfferMethodUnavailable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return (
    message.includes('not available to mobile clients') ||
    message.includes('method_not_found') ||
    message.includes('Method not found')
  )
}

function toRemoteOfferCreateParams(params: BotCreateParams): BotRemoteOfferCreateParams {
  const {
    fromOffer: _fromOffer,
    fromShare: _fromShare,
    handOff: _handOff,
    takingOver: _takingOver,
    importFrom: _importFrom,
    ...create
  } = params
  return create
}

/** Reserves the offer on its proposing host, creates the bot on the destination host, and settles the receipt. */
export async function acceptMobileRemoteBotOffer(
  sourceClient: RpcClient,
  destinationClient: RpcClient,
  destinationInstallationId: string,
  offer: BotOfferKey,
  params: BotCreateParams
): Promise<BotOfferSourceState> {
  const create = toRemoteOfferCreateParams(params)
  const reserved = botOfferReserve.interpret(
    await botOfferReserve.request(sourceClient, {
      offer,
      destinationInstallationId,
      create
    })
  )
  if (reserved.result) {
    return reserved
  }
  const receipt = botOfferCreateRemote.interpret(
    await botOfferCreateRemote.request(destinationClient, {
      reservation: reserved.reservation,
      create
    })
  )
  const settled = botOfferSettle.interpret(await botOfferSettle.request(sourceClient, receipt))
  if (settled === null) {
    throw new Error('The remote bot creation attempt was abandoned. Please try again.')
  }
  return settled
}

/** Looks up an in-flight remote reservation on the destination host, abandoning it if never created, and settles it. */
export async function recoverMobileRemoteBotOffer(
  sourceClient: RpcClient,
  destinationClient: RpcClient,
  state: BotOfferSourceState
): Promise<BotOfferSourceState | null> {
  const { reservation } = state
  const lookedUp = botOfferLookupRemote.interpret(
    await botOfferLookupRemote.request(destinationClient, reservation)
  )
  const receipt =
    lookedUp ??
    (state.result
      ? null
      : botOfferAbandonRemote.interpret(
          await botOfferAbandonRemote.request(destinationClient, reservation)
        ))
  return receipt
    ? botOfferSettle.interpret(await botOfferSettle.request(sourceClient, receipt))
    : state
}
