// Bots of this computer that their owner offers to one person of the team, who may then have them moved to a
// computer of theirs. Orca Cloud decides who gets a bot. What is saved here says who may read it for that, and it
// says so no longer from the moment the offer is taken back.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { BotOwnerOffer } from '#shared/bots/move/bot-move'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { BotControllerDependencies } from '../core/bot-controller'
import { persistBotStore, requireBotStore, type BotStore } from '../core/bot-controller-store'

const OFFERS_PATH = '/v1/connector/bot-offers'
const Answer = lazyZodSchema(() => z.object({ state: z.string() }))

export function botOwnerOffers(
  deps: () => BotControllerDependencies,
  /** The bots queue: one change of a bot at a time. */
  queue: <T>(work: (store: BotStore) => Promise<T>) => Promise<T>,
  /** Ends the move that an offer began. */
  stopMove: (botId: string) => Promise<void>
) {
  const rowOf = (botId: string) =>
    deps().getStore()?.parts.bots.getBotOfferRow('botOwnerOffer', botId)
  /** `instead`: only where that offer still is the bot's. */
  const save = (botId: string, row: BotOwnerOffer | undefined, instead?: BotOwnerOffer) =>
    queue(async (store) => {
      const { bots } = store.parts
      const before = bots.getBotOfferRow('botOwnerOffer', botId)
      if (instead && before?.offerId !== instead.offerId) {
        return
      }
      bots.saveBotOfferRow('botOwnerOffer', botId, row)
      try {
        await persistBotStore(store)
      } catch (error) {
        bots.saveBotOfferRow('botOwnerOffer', botId, before)
        throw error
      }
      deps().notifyBotsWritten(false)
    })
  const call = async (offerId: string, method: 'PUT' | 'DELETE', body?: object) => {
    const cloud = deps().connectorCloud?.()
    const account = cloud?.signedInAccount()
    if (!cloud || !account) {
      return 'signed_out'
    }
    const path = `${OFFERS_PATH}/${encodeURIComponent(account)}/${offerId}`
    const result = await cloud.call(path, body, Answer, { method })
    return result.ok ? null : (result.error ?? 'unreachable')
  }
  /** What the cloud doesn't hear now it hears at the next start. */
  const tellEnded = async (botId: string, row: BotOwnerOffer) => {
    const error = await call(row.offerId, 'DELETE')
    if (!error || error === 'unknown_offer') {
      await save(botId, undefined, row)
    }
  }
  const end = async (botId: string): Promise<void> => {
    const row = rowOf(botId)
    if (row) {
      await save(botId, { ...row, ended: true }, row)
      await stopMove(botId)
      await tellEnded(botId, row)
    }
  }
  const open = (botId: string) => {
    const row = rowOf(botId)
    return row?.ended ? undefined : row
  }
  const put = ({ offerId, orgId, to }: BotOwnerOffer, botId: string) =>
    call(offerId, 'PUT', { v: 1, orgId, botId, to, anywhere: true })
  /** Those that the cloud said stand. What it says later it says to the move, which it opens. */
  const confirmed = new Set<string>()
  return {
    of: open,
    end,
    /** Whether the offer stands at the cloud too, where it can end without this computer: null, or why it
     *  can't be told. One that ended there ends here. */
    confirm: async (botId: string): Promise<string | null> => {
      const row = open(botId)
      if (!row || confirmed.has(row.offerId)) {
        return null
      }
      // The same offer sent again changes nothing.
      const error = await put(row, botId)
      if (error === 'already_used') {
        await end(botId)
        return null
      }
      if (!error) {
        confirmed.add(row.offerId)
      }
      return error
    },
    /** Null, or why it can't be offered. */
    make: async (
      botId: string,
      offer: Omit<BotOwnerOffer, 'offerId' | 'ended'>
    ): Promise<string | null> => {
      await end(botId)
      if (rowOf(botId)) {
        // The cloud hasn't heard yet that the last one ended, and would never again.
        return 'unreachable'
      }
      const row = { ...offer, offerId: randomUUID() }
      await save(botId, row)
      const error = await put(row, botId)
      // Without a clear no it may have got there.
      await (error === 'unreachable' ? end(botId) : error && save(botId, undefined, row))
      return error
    },
    /** At start. */
    settle: async (): Promise<void> => {
      for (const [botId, row] of requireBotStore(
        deps().getStore()
      ).parts.bots.getBotOwnerOffers()) {
        // One that was deleted or went may come back, and isn't offered then.
        const isHere = deps().getStore()?.parts.bots.hasBotId(botId)
        await (row.ended ? tellEnded(botId, row) : isHere || end(botId))
      }
    }
  }
}
