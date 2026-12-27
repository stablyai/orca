import { createHash, randomUUID } from 'node:crypto'
import type { Bot } from '../../../shared/bot-types'
import { withAcceptedOffer } from '../../../shared/bots/create/bot-proposal'
import { serializeOrcadMigrationValue } from '../../../shared/orcad-migration/orcad-migration-manifest'
import {
  botOfferSourceKey,
  type BotOfferDestinationState,
  type BotOfferKey,
  type BotOfferSourceState,
  type BotRemoteOfferCreateParams,
  type BotRemoteOfferReceipt,
  type BotRemoteOfferReservation
} from '../../../shared/rpc-contract/bot-remote-offer-params'
import type { BotOfferStore } from '../core/bot-controller-store'

export function botOfferCreateDigest(create: BotRemoteOfferCreateParams): string {
  return createHash('sha256').update(serializeOrcadMigrationValue(create)).digest('hex')
}

function sameReservation(
  left: BotRemoteOfferReservation,
  right: BotRemoteOfferReservation
): boolean {
  return serializeOrcadMigrationValue(left) === serializeOrcadMigrationValue(right)
}

export function readBotOfferSource(store: BotOfferStore, offer: BotOfferKey) {
  return store.parts.bots.getBotOfferRow('botOfferSource', botOfferSourceKey(offer)) ?? null
}

export function reserveBotOffer(
  store: BotOfferStore,
  offer: BotOfferKey,
  sourceInstallationId: string,
  destinationInstallationId: string,
  digest: string
): { state: BotOfferSourceState; changed: boolean } {
  const proposer = store.getBots().find((bot) => bot.id === offer.botId)
  if (!proposer) {
    throw new Error('The bot that proposed this bot is gone.')
  }
  const existing = readBotOfferSource(store, offer)
  if (existing) {
    if (
      existing.reservation.sourceInstallationId !== sourceInstallationId ||
      existing.reservation.destinationInstallationId !== destinationInstallationId ||
      existing.reservation.digest !== digest
    ) {
      throw new Error('This offer already has a different reservation.')
    }
    return { state: existing, changed: false }
  }
  if (proposer.acceptedOffers?.some(({ offerId }) => offerId === offer.offerId)) {
    throw new Error('A bot was already created from this offer on this computer.')
  }
  const state = {
    reservation: {
      offer,
      sourceInstallationId,
      destinationInstallationId,
      attemptId: randomUUID(),
      digest
    }
  }
  // Older hosts only consult acceptedOffers. A missing local bot ID fences the card there.
  store.saveBot({
    ...proposer,
    acceptedOffers: withAcceptedOffer(proposer, offer.offerId, state.reservation.attemptId)
  })
  store.parts.bots.saveBotOfferRow('botOfferSource', botOfferSourceKey(offer), state)
  return { state, changed: true }
}

export function settleBotOffer(
  store: BotOfferStore,
  { reservation, result }: BotRemoteOfferReceipt
): { state: BotOfferSourceState | null; changed: boolean } {
  const { offer } = reservation
  const current = readBotOfferSource(store, offer)
  if (!current && result.state === 'abandoned') {
    return { state: null, changed: false }
  }
  if (!current || !sameReservation(current.reservation, reservation)) {
    throw new Error('The destination receipt does not match the current reservation.')
  }
  const key = botOfferSourceKey(offer)
  if (result.state === 'abandoned') {
    if (current.result) {
      throw new Error('This offer already created a bot.')
    }
    const proposer = store.getBots().find((bot) => bot.id === offer.botId)
    if (proposer) {
      store.saveBot({
        ...proposer,
        acceptedOffers: proposer.acceptedOffers?.filter(
          (entry) => entry.offerId !== offer.offerId || entry.botId !== reservation.attemptId
        )
      })
    }
    store.parts.bots.saveBotOfferRow('botOfferSource', key)
    return { state: null, changed: true }
  }
  if (current.result) {
    if (current.result.botId !== result.botId) {
      throw new Error('The offer already created a different bot.')
    }
    if (current.result.state === 'deleted' || current.result.state === result.state) {
      return { state: current, changed: false }
    }
  }
  const settled = { reservation, result }
  store.parts.bots.saveBotOfferRow('botOfferSource', key, settled)
  return { state: settled, changed: true }
}

export function botOfferDestinationKey({
  sourceInstallationId,
  offer,
  attemptId
}: BotRemoteOfferReservation): string {
  return JSON.stringify([sourceInstallationId, offer.botId, offer.offerId, attemptId])
}

export function readBotOfferDestination(
  store: BotOfferStore,
  reservation: BotRemoteOfferReservation
) {
  const current = store.parts.bots.getBotOfferRow(
    'botOfferDestination',
    botOfferDestinationKey(reservation)
  )
  if (current && !sameReservation(current.reservation, reservation)) {
    throw new Error('The request does not match the saved reservation.')
  }
  return current
}

export function writeBotOfferDestination(
  store: BotOfferStore,
  next: BotOfferDestinationState,
  draft?: Bot
): void {
  const key = botOfferDestinationKey(next.reservation)
  const previous = store.parts.bots.getBotOfferRow('botOfferDestination', key)
  if (draft) {
    store.saveBotOfferDraft(draft)
  } else if (previous?.state === 'pending' && next.state !== 'pending') {
    store.saveBotOfferDraft(previous)
  }
  store.parts.bots.saveBotOfferRow('botOfferDestination', key, next)
}
