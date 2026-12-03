import { createHash, randomUUID } from 'node:crypto'
import { serializeOrcadMigrationValue } from '../../shared/orcad-migration/orcad-migration-manifest'
import {
  botOfferSourceKey,
  type BotOfferDestinationState,
  type BotOfferKey,
  type BotOfferSourceState,
  type BotRemoteOfferCreateParams,
  type BotRemoteOfferReceipt,
  type BotRemoteOfferReservation
} from '../../shared/rpc-contract/bot-remote-offer-params'
import type { BotOfferStore } from './bot-controller-store'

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
  return store.getBotOfferJournal().source?.[botOfferSourceKey(offer)] ?? null
}

export function reserveBotOffer(
  store: BotOfferStore,
  offer: BotOfferKey,
  sourceInstallationId: string,
  destinationInstallationId: string,
  digest: string
): BotOfferSourceState {
  const proposer = store.getBots().find((bot) => bot.id === offer.botId)
  if (!proposer) {
    throw new Error('The bot that proposed this bot is gone.')
  }
  if (proposer.acceptedOffers?.some(({ offerId }) => offerId === offer.offerId)) {
    throw new Error('A bot was already created from this offer on this computer.')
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
    return existing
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
  const journal = store.getBotOfferJournal()
  store.saveBotOfferJournal({
    ...journal,
    source: { ...journal.source, [botOfferSourceKey(offer)]: state }
  })
  return state
}

export function settleBotOffer(
  store: BotOfferStore,
  { reservation, result }: BotRemoteOfferReceipt
) {
  const { offer } = reservation
  const current = readBotOfferSource(store, offer)
  if (!current && result.state === 'abandoned') {
    return null
  }
  if (!current || !sameReservation(current.reservation, reservation)) {
    throw new Error('The destination receipt does not match the current reservation.')
  }
  const journal = store.getBotOfferJournal()
  const key = botOfferSourceKey(offer)
  if (result.state === 'abandoned') {
    if (current.result) {
      throw new Error('This offer already created a bot.')
    }
    const source = { ...journal.source }
    delete source[key]
    store.saveBotOfferJournal({ ...journal, source })
    return null
  }
  if (current.result) {
    if (current.result.botId !== result.botId) {
      throw new Error('The offer already created a different bot.')
    }
    if (current.result.state === 'deleted' || current.result.state === result.state) {
      return current
    }
  }
  const settled = { reservation, result }
  store.saveBotOfferJournal({ ...journal, source: { ...journal.source, [key]: settled } })
  return settled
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
  const current = store.getBotOfferJournal().destination?.[botOfferDestinationKey(reservation)]
  if (current && !sameReservation(current.reservation, reservation)) {
    throw new Error('The request does not match the saved reservation.')
  }
  return current
}

export function writeBotOfferDestination(
  store: BotOfferStore,
  next: BotOfferDestinationState
): void {
  const journal = store.getBotOfferJournal()
  store.saveBotOfferJournal({
    ...journal,
    destination: { ...journal.destination, [botOfferDestinationKey(next.reservation)]: next }
  })
}
