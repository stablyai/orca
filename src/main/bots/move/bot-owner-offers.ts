// Bots of this computer that their owner offers to one person of the team, who may then have them moved to a
// computer of theirs. Orca Cloud decides who gets a bot. What is saved here says who may read it for that, and it
// says so no longer from the moment the offer is taken back.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { BotOwnerOffer } from '#shared/bots/move/bot-move'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { BotControllerDependencies } from '../core/bot-controller'
import { persistBotStore, requireBotStore, type BotStore } from '../core/bot-controller-store'

const OFFERS_PATH = '/v1/connector/bot-offers'
const Answer = lazyZodSchema(() => z.object({ state: z.string() }))

type NewOffer = Omit<BotOwnerOffer, 'offerId' | 'accountId' | 'ended'>

export function botOwnerOffers(
  deps: () => BotControllerDependencies,
  /** The bots queue: one change of a bot at a time. */
  queue: <T>(work: (store: BotStore) => Promise<T>) => Promise<T>,
  /** Ends the move that this offer began. */
  stopMove: (botId: string, offerId: string) => Promise<void>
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
  const call = async (
    { accountId, offerId }: BotOwnerOffer,
    method: 'PUT' | 'DELETE',
    body?: object
  ) => {
    const cloud = deps().connectorCloud?.()
    if (!cloud || cloud.signedInAccount() !== accountId) {
      return 'signed_out'
    }
    const path = `${OFFERS_PATH}/${encodeURIComponent(accountId)}/${offerId}`
    const result = await cloud.call(path, body, Answer, { method })
    return result.ok ? null : (result.error ?? 'unreachable')
  }
  /** What the cloud doesn't hear now it hears at the next start. */
  const tellEnded = async (botId: string, row: BotOwnerOffer) => {
    const error = await call(row, 'DELETE')
    if (!error || error === 'unknown_offer') {
      await save(botId, undefined, row)
    }
  }
  /** `offerId`: that one alone, as the bot may have a newer one by now. */
  const end = async (botId: string, offerId?: string): Promise<void> => {
    const row = rowOf(botId)
    if (row && (!offerId || row.offerId === offerId)) {
      await save(botId, { ...row, ended: true }, row)
      await stopMove(botId, row.offerId)
      await tellEnded(botId, row)
    }
  }
  /** One offer of a bot after the other: two at once would leave one that only the cloud knows. */
  const making = new Map<string, Promise<void>>()
  const open = (botId: string) => {
    const row = rowOf(botId)
    // One that got a new owner here was offered by the old one.
    const isTheirs = !deps().getStore()?.parts.bots.getBotOfferRow('botOldOwner', botId)
    return row && !row.ended && isTheirs ? row : undefined
  }
  /** Who said no to the last one, by bot. Only for its owner to read, so a start forgets it. */
  const declined = new Map<string, string>()
  const make = async (botId: string, offer: NewOffer, seen?: string): Promise<string | null> => {
    if (standing(botId).offer?.offerId !== seen) {
      return 'changed'
    }
    const accountId = deps().connectorCloud?.()?.signedInAccount()
    if (!accountId) {
      return 'signed_out'
    }
    declined.delete(botId)
    await end(botId)
    if (rowOf(botId)) {
      // The cloud hasn't heard yet that the last one ended, and would never again.
      return 'unreachable'
    }
    const row = { ...offer, accountId, offerId: randomUUID() }
    await save(botId, row)
    const error = await call(row, 'PUT', {
      v: 1,
      orgId: row.orgId,
      botId,
      to: row.to,
      anywhere: true
    })
    // Without a clear no it may have got there.
    await (error === 'unreachable' ? end(botId, row.offerId) : error && save(botId, undefined, row))
    // Taken back while it was sent. The cloud then keeps it ended, whichever it heard first.
    return error ?? (open(botId)?.offerId === row.offerId ? null : 'taken_back')
  }
  /** What everybody is shown of it, and may do. `seen` with `make`: the offer that a window knew of. */
  const standing = (botId: string) => {
    const { connectorCloud, offersOwners, hasTeam } = deps()
    const isOn = offersOwners?.() ?? null
    const account = connectorCloud?.()?.signedInAccount()
    const row = open(botId)
    const offer = row && (!account || row.accountId === account) ? row : undefined
    return {
      isOn,
      canAsk: isOn === true && hasTeam?.() === true,
      offer,
      /** Also for the person asked. */
      canAnswer: isOn === true && offer !== undefined,
      declined: declined.get(botId)
    }
  }
  return {
    of: open,
    end,
    standing,
    decline: async (botId: string, offerId: string): Promise<void> => {
      const row = open(botId)
      if (row?.offerId === offerId) {
        declined.set(botId, row.to)
        await end(botId, offerId)
      }
    },
    /** The bot has another owner, and the cloud ended the offer as it got them. */
    forget: async (botId: string): Promise<void> => {
      await end(botId)
      await (rowOf(botId) && save(botId, undefined))
    },
    /** Null, or why it can't be offered. */
    make: (botId: string, offer: NewOffer, seen?: string): Promise<string | null> =>
      runKeyedSerializedOperation(making, botId, () => make(botId, offer, seen)),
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
