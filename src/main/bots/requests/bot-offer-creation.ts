// Creating a bot from a bot's offer card: one bot per card, however many devices press Create. The
// card's bot and the proposer's record of it are saved together; an install that follows (a template's
// package) is part of the same step, so other callers wait for it, and a failed one reopens the card.
import type { Bot } from '../../../shared/bot-types'
import { withAcceptedOffer } from '../../../shared/bots/create/bot-proposal'
import type { BotCreateParams } from '../../../shared/rpc-contract/bots-params'
import { botOfferSourceKey } from '../../../shared/rpc-contract/bot-remote-offer-params'
import {
  persistBotStore,
  requireBotOfferStore,
  type BotAllocationCheckpoint,
  type BotOfferStore,
  type BotStore
} from '../core/bot-controller-store'
import type { BotOrigin } from '../core/bot-controller'
import { assertOfferProjectHere, resolveOfferProject } from './bot-offer-access'
import { botRemoteOfferCreation } from './bot-remote-offer-creation'

type FromOffer = NonNullable<BotCreateParams['fromOffer']>
export type BotOfferCreateInput = BotCreateParams & { fromOffer: FromOffer }
export type BotOfferCreated = { bot: Bot | null; existing: boolean }
export type BotOfferCreationDeps = {
  /** Runs `work` in the bots queue with the store. */
  queue: <T>(work: (store: BotStore) => Promise<T>) => Promise<T>
  /** The new bot with its home written, not yet saved; runs inside the queue. */
  makeBot: (
    store: BotStore,
    input: BotCreateParams,
    origin?: BotOrigin,
    checkpoint?: BotAllocationCheckpoint
  ) => Promise<Bot>
  notify: () => void
  deleteBot: (botId: string) => Promise<unknown>
}

export function botOfferCreation(deps: BotOfferCreationDeps) {
  const creating = new Map<string, Promise<BotOfferCreated>>()
  const pendingSourceNotices = new Map<string, () => void>()
  const saved = async (store: BotStore) => {
    await persistBotStore(store)
    deps.notify()
  }
  const journal = <T>(work: (store: BotOfferStore) => Promise<T> | T) =>
    deps.queue(async (store) => {
      requireBotOfferStore(store)
      const result = await work(store)
      await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
      for (const [botId, publish] of pendingSourceNotices) {
        pendingSourceNotices.delete(botId)
        publish()
      }
      return result
    })
  const updateSource = <T>(
    botId: string,
    write: (store: BotOfferStore) => { state: T; changed: boolean },
    publish: () => void
  ) =>
    journal((store) => {
      const { state, changed } = write(store)
      // A failed flush leaves the row staged, so its notice survives until the next successful flush.
      if (changed) {
        pendingSourceNotices.set(botId, publish)
      }
      return state
    })

  /** The card's bot, made and recorded together, or the one it already made (null once deleted). */
  const accept = (input: BotOfferCreateInput, origin?: BotOrigin) =>
    deps.queue(async (store): Promise<BotOfferCreated> => {
      const proposer = store.getBots().find((bot) => bot.id === input.fromOffer.botId)
      if (!proposer) {
        throw new Error('bot_not_found')
      }
      if (
        store.parts?.bots?.getBotOfferRow?.('botOfferSource', botOfferSourceKey(input.fromOffer))
      ) {
        throw new Error('This offer already has a reservation on another computer.')
      }
      const accepted = proposer.acceptedOffers?.find(
        (entry) => entry.offerId === input.fromOffer.offerId
      )
      if (accepted) {
        return {
          bot: store.getBots().find((bot) => bot.id === accepted.botId) ?? null,
          existing: true
        }
      }
      if (input.projectId) {
        assertOfferProjectHere(store, input.projectId)
      }
      const bot = await deps.makeBot(store, input, origin)
      store.saveBot(bot)
      store.saveBot({
        ...proposer,
        acceptedOffers: withAcceptedOffer(proposer, input.fromOffer.offerId, bot.id),
        updatedAt: Date.now()
      })
      await saved(store)
      return { bot, existing: false }
    })

  /** Reopens a card whose bot was rolled back; an owner's later delete keeps the card answered. */
  const reopen = (fromOffer: FromOffer, botId: string) =>
    deps.queue(async (store) => {
      const proposer = store.getBots().find((bot) => bot.id === fromOffer.botId)
      if (proposer) {
        store.saveBot({
          ...proposer,
          acceptedOffers: proposer.acceptedOffers?.filter(
            (entry) => !(entry.offerId === fromOffer.offerId && entry.botId === botId)
          ),
          updatedAt: Date.now()
        })
        await saved(store)
      }
    })

  const local = (
    input: BotOfferCreateInput,
    origin?: BotOrigin,
    install?: (bot: Bot) => Promise<Bot>
  ): Promise<BotOfferCreated> => {
    const key = botOfferSourceKey(input.fromOffer)
    const pending = creating.get(key)
    if (pending) {
      return pending.then((made) => ({ ...made, existing: true }))
    }
    const creation = (async () => {
      const made = await accept(input, origin)
      if (made.existing || !made.bot || !install) {
        return made
      }
      const bot = made.bot
      try {
        return { bot: await install(bot), existing: false }
      } catch (error) {
        // The install already removed the partly made bot.
        await reopen(input.fromOffer, bot.id)
        throw error
      }
    })().finally(() => creating.delete(key))
    creating.set(key, creation)
    return creation
  }
  return {
    /** A bot's `--project`, as this computer knows it. */
    project: (selector: string) =>
      deps.queue(async (store) => resolveOfferProject(store, selector)),
    local,
    journal,
    updateSource,
    remote: botRemoteOfferCreation({ ...deps, queue: journal })
  }
}
