// What is saved of a move to this computer, and how it may change.
import { isDeepStrictEqual } from 'node:util'
import type { Bot } from '#shared/bot-types'
import { BotMoveIdentity, type BotArrivalState } from '#shared/bots/move/bot-move'
import { persistBotStore, type BotStore } from '../core/bot-controller-store'

export function assertCopy(ok: unknown): asserts ok {
  if (!ok) {
    throw new Error('bot_move_changed')
  }
}

/** Once the cloud was asked, the copy that was checked before is the one that may have to live here. */
export function assertCopyMayChange(row: BotArrivalState | undefined): void {
  assertCopy(!row?.asked || row.state !== 'arriving')
}

const copyOf = ({ path, home, chats }: BotArrivalState) => ({ path, home, chats })

/** On disk, or as it was. The queue lets nobody read what is in between. */
export async function save(
  store: BotStore,
  row: BotArrivalState,
  bot?: Bot,
  /** Writes what may only be here with the bot; a later try writes it again. */
  keep?: () => () => void
): Promise<void> {
  const { bots } = store.parts
  const before = bots.getBotOfferRow('botArrival', row.move.moveId)
  const next = before?.left ? { ...row, left: before.left } : row
  if (before && next.state === 'arriving' && !isDeepStrictEqual(copyOf(before), copyOf(next))) {
    assertCopyMayChange(before)
  }
  // Else another try took its copy over, or it was given up, while this was on its way.
  assertCopy(!before || before.state === 'arriving' || next.state !== 'arriving')
  const left = bot && bots.getBotOfferRow('botDeparture', bot.id)
  let undo: (() => void) | undefined
  try {
    bots.saveBotOfferRow('botArrival', row.move.moveId, next)
    if (bot) {
      // It may have been here before: then what it left here is its own again, and goes for what it brings.
      bots.saveBotOfferRow('botDeparture', bot.id)
      store.saveBot(bot)
    }
    undo = keep?.()
    await persistBotStore(store)
  } catch (error) {
    bots.saveBotOfferRow('botArrival', row.move.moveId, before)
    void (bot && store.removeBot(bot))
    undo?.()
    if (bot) {
      bots.saveBotOfferRow('botDeparture', bot.id, left)
    }
    await persistBotStore(store).catch(() => undefined)
    throw error
  }
}

export function readMove(store: BotStore, input: BotMoveIdentity) {
  const move = BotMoveIdentity.parse(input)
  const row = store.parts.bots.getBotOfferRow('botArrival', move.moveId)
  if (row && !isDeepStrictEqual(row.move, move)) {
    throw new Error('bot_move_conflict')
  }
  return { move, row }
}
