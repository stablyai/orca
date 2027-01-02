import { isDeepStrictEqual } from 'node:util'
import type { Bot } from '#shared/bot-types'
import type { BotMoveIdentity } from '#shared/bots/move/bot-move'
import type { BotStore } from '../core/bot-controller-store'

/** The one check before anything touches a moved bot's sign-ins, on either of its two computers: the bot that
 *  went from here, or is here now, with exactly this move and for the account that is signed in here. */
export function botMovedWith(
  store: BotStore,
  account: string | null,
  move: BotMoveIdentity
): Bot | undefined {
  const { bots } = store.parts
  const isIts = (row: { move: BotMoveIdentity } | undefined) =>
    account === move.account && isDeepStrictEqual(row?.move, move)
  const left = bots.getBotOfferRow('botDeparture', move.botId)
  if (left?.state === 'gone' && isIts(left)) {
    return left.bot
  }
  const came = bots.getBotOfferRow('botArrival', move.moveId)
  return came?.state === 'arrived' && !came.home && !came.left && isIts(came)
    ? store.getBots().find(({ id, deleting }) => id === move.botId && !deleting)
    : undefined
}
