// A bot that moves here keeps its id. Until the move is decided it is a pending bot, which takes no
// message and runs nothing. The decision is on disk before the bot goes live or the other computer hears
// it, so a restart finishes what was decided and never decides again.
import { isDeepStrictEqual } from 'node:util'
import type { Bot } from '#shared/bot-types'
import type { BotMoveIdentity } from '#shared/bots/move/bot-move'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import type { BotCreateParams } from '#shared/rpc-contract/bots-params'
import type { ChatMoveAnswer } from '#shared/rpc-contract/chat-move/chat-move-params'
import { persistBotStore, type BotStore } from '../core/bot-controller-store'
import type { BotOfferCreationDeps } from '../requests/bot-offer-creation'

type Dependencies = Pick<BotOfferCreationDeps, 'makeBot' | 'deleteBot' | 'notify'> & {
  /** Runs `work` in the bots queue and resolves once what it wrote is on disk. */
  queue: <T>(work: (store: BotStore) => Promise<T> | T) => Promise<T>
}

const arrivingBots = (store: BotStore) =>
  store.getBotsIncludingPending().filter((bot) => bot.arriving)

const arrivingBot = (store: BotStore, botId: string) =>
  arrivingBots(store).find((bot) => bot.id === botId)

const savedMove = (store: BotStore, moveId: string) =>
  store.parts.bots.getBotOfferRow('botArrival', moveId)

function stateOf(store: BotStore, move: BotMoveIdentity) {
  const saved = savedMove(store, move.moveId)
  if (saved && !isDeepStrictEqual(saved.move, move)) {
    throw new Error('bot_move_conflict')
  }
  return saved?.state
}

const answerOf = (state: ReturnType<typeof stateOf>): ChatMoveAnswer =>
  state === 'arrived' || state === 'cancelled' ? state : 'absent'

export function botArrivals(deps: Dependencies) {
  const operations = new Map<string, Promise<void>>()
  const forBot = <T>(botId: string, work: () => Promise<T>) =>
    runKeyedSerializedOperation(operations, botId, work)

  const save = (move: BotMoveIdentity, state: 'arriving' | 'arrived' | 'cancelled') =>
    deps.queue((store) =>
      store.parts.bots.saveBotOfferRow('botArrival', move.moveId, { move, state })
    )

  /** Carries out what was decided for the bot waiting here; one still undecided stays as it is. */
  const settle = async (botId: string) => {
    const { bot, state } = await deps.queue((store) => {
      const bot = arrivingBot(store, botId)
      return { bot, state: bot?.arriving && savedMove(store, bot.arriving)?.state }
    })
    if (!bot || state === 'arriving') {
      return
    }
    if (state !== 'arrived') {
      await deps.deleteBot(botId)
    }
    await deps.queue((store) => {
      const latest = arrivingBot(store, botId)
      if (latest && state === 'arrived') {
        const { arriving: _, ...live } = latest
        store.saveBot({ ...live, updatedAt: Date.now() })
      }
      store.saveBotOfferDraft({ botId })
    })
    deps.notify()
  }

  const settleLater = (botId: string) =>
    settle(botId).catch((error: unknown) =>
      console.warn('[bots] could not finish a move here; the next start tries again', error)
    )

  const decide = (move: BotMoveIdentity, decision: 'arrived' | 'cancelled') =>
    forBot(move.botId, async (): Promise<ChatMoveAnswer> => {
      const before = await deps.queue((store) => ({
        state: stateOf(store, move),
        bot: arrivingBot(store, move.botId)
      }))
      if (before.state === 'arrived' || before.state === 'cancelled') {
        await settleLater(move.botId)
        return before.state
      }
      if (decision === 'arrived' && (before.state !== 'arriving' || !homeMade(before.bot))) {
        return 'absent'
      }
      try {
        await save(move, decision)
      } catch (error) {
        // Not known to be on disk, so nothing here may act on it.
        await deps
          .queue((store) => {
            store.parts.bots.saveBotOfferRow(
              'botArrival',
              move.moveId,
              before.state && { move, state: before.state }
            )
          })
          .catch(() => undefined)
        throw error
      }
      await settleLater(move.botId)
      return decision
    })

  return {
    /** Makes the pending bot with its home, or finds the one this move already made. */
    arrive: (move: BotMoveIdentity, input: BotCreateParams): Promise<Bot | ChatMoveAnswer> =>
      forBot(move.botId, async () => {
        await settle(move.botId)
        const { state, waiting, taken } = await deps.queue((store) => ({
          state: stateOf(store, move),
          waiting: arrivingBot(store, move.botId),
          taken: store.getBots().some((bot) => bot.id === move.botId)
        }))
        if (state === 'arrived' || state === 'cancelled') {
          return state
        }
        if (taken || (waiting && waiting.arriving !== move.moveId)) {
          throw new Error('bot_move_bot_exists')
        }
        if (waiting && homeMade(waiting)) {
          return waiting
        }
        if (waiting) {
          // A stop cut it while its home was being made.
          await deps.deleteBot(waiting.id)
        }
        const origin = { id: move.botId, arriving: move.moveId, firstRun: undefined }
        return deps.queue(async (store) => {
          const bot = await deps.makeBot(store, input, origin, async (draft) => {
            store.parts.bots.saveBotOfferRow('botArrival', move.moveId, { move, state: 'arriving' })
            store.saveBotOfferDraft(draft)
            await persistBotStore(store)
          })
          store.saveBotOfferDraft(bot)
          return bot
        })
      }),
    /** Every later ask answers the same, whichever of the two came first. */
    open: (move: BotMoveIdentity) => decide(move, 'arrived'),
    cancel: (move: BotMoveIdentity) => decide(move, 'cancelled'),
    decision: (move: BotMoveIdentity) => deps.queue((store) => answerOf(stateOf(store, move))),
    /** At start: a decision that a stop cut before the bot went live or its home was removed. */
    resume: async () => {
      const waiting = await deps.queue((store) => arrivingBots(store).map((bot) => bot.id))
      for (const botId of waiting) {
        await forBot(botId, () => settleLater(botId))
      }
    }
  }
}

/** While its home is being made, a pending bot holds its own id in place of the workspace's. */
const homeMade = (bot: Bot | undefined) => bot !== undefined && bot.folderWorkspaceId !== bot.id
