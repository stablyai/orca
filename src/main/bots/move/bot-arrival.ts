// A bot that moves here. Until the move is decided it is a pending bot with an id, a folder and a
// workspace this computer chose, so nothing the other computer sends names what is made or removed
// here. It gets its own id when it goes live. The decision is on disk before that and before the other
// computer hears it, so a restart finishes what was decided and never decides again.
import { isDeepStrictEqual } from 'node:util'
import type { z } from 'zod'
import type { Bot } from '#shared/bot-types'
import { BotMoveIdentity, type BotArrivalState } from '#shared/bots/move/bot-move'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { BotCreate } from '#shared/rpc-contract/bots-params'
import type { ChatMoveAnswer } from '#shared/rpc-contract/chat-move/chat-move-params'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { persistBotStore, type BotStore } from '../core/bot-controller-store'
import type { BotOfferCreationDeps } from '../requests/bot-offer-creation'

const ArrivingBot = lazyZodSchema(() =>
  BotCreate.pick({
    name: true,
    agent: true,
    launch: true,
    permissionMode: true,
    avatar: true,
    avatarColor: true,
    avatarOutfit: true
  }).strict()
)
type ArrivingBot = z.input<typeof ArrivingBot>

type Dependencies = Pick<BotOfferCreationDeps, 'makeBot' | 'notify'> & {
  store: () => BotStore
  /** Runs `work` in the bots queue and resolves once what it wrote is on disk. */
  queue: <T>(work: (store: BotStore) => Promise<T> | T) => Promise<T>
  /** Removes the folder and workspace made for this pending bot, and nothing it can't prove is its. */
  removeHome: (bot: Bot) => Promise<void>
  /** Writes the bot's own id into the files Orca keeps in its home. */
  rewriteHome: (bot: Bot) => Promise<void>
}

const arrivingBots = (store: BotStore) =>
  store.getBotsIncludingPending().filter((bot) => bot.arriving !== undefined)

const arrivalOf = (store: BotStore, moveId: string) =>
  store.parts.bots.getBotOfferRow('botArrival', moveId)

const answerOf = (state: string | undefined): ChatMoveAnswer =>
  state === 'arrived' || state === 'cancelled' ? state : 'absent'

/** While its home is being made, a pending bot holds its own id in place of the workspace's. */
const homeMade = (bot: Bot | undefined) => bot !== undefined && bot.folderWorkspaceId !== bot.id

export function botArrivals(deps: Dependencies) {
  const operations = new Map<string, Promise<void>>()
  // One lane for every move: what is read here still holds when it is written.
  const inLane = <T>(work: () => Promise<T>) =>
    runKeyedSerializedOperation(operations, 'arrivals', work)

  const read = (input: BotMoveIdentity) => {
    const move = BotMoveIdentity.parse(input)
    const store = deps.store()
    const saved = arrivalOf(store, move.moveId)
    if (saved && !isDeepStrictEqual(saved.move, move)) {
      throw new Error('bot_move_conflict')
    }
    const bot = arrivingBots(store).find((entry) => entry.arriving === move.moveId)
    return { move, state: saved?.state, bot }
  }

  /** Changes the saved move in one step: on disk, or as it was. Nothing in between can be read. */
  const save = async (store: BotStore, change: () => void, undo: () => void) => {
    change()
    try {
      await persistBotStore(store)
    } catch (error) {
      undo()
      await persistBotStore(store).catch(() => undefined)
      throw error
    }
  }

  const dropDraft = (bot: Bot) => deps.queue((store) => store.saveBotOfferDraft({ botId: bot.id }))

  /** Carries out what was decided for the bot waiting here; one still undecided stays as it is. */
  const settle = async (bot: Bot) => {
    const saved = bot.arriving === undefined ? undefined : arrivalOf(deps.store(), bot.arriving)
    if (saved?.state === 'arriving') {
      return
    }
    if (saved?.state === 'arrived') {
      const { arriving: _, ...rest } = bot
      const live: Bot = { ...rest, id: saved.move.botId, updatedAt: Date.now() }
      await deps.rewriteHome(live)
      await deps.queue((store) => {
        store.saveBot(live)
        store.saveBotOfferDraft({ botId: bot.id })
      })
    } else {
      await deps.removeHome(bot)
      await dropDraft(bot)
    }
    deps.notify()
  }

  const settleLater = (bot: Bot | undefined) =>
    bot &&
    settle(bot).catch((error: unknown) =>
      console.warn('[bots] could not finish a move here; the next start tries again', error)
    )

  const decide = (input: BotMoveIdentity, decision: 'arrived' | 'cancelled') =>
    inLane(async (): Promise<ChatMoveAnswer> => {
      const { move, state, bot } = read(input)
      if (state === 'arrived' || state === 'cancelled') {
        await settleLater(bot)
        return state
      }
      if (decision === 'arrived') {
        if (state !== 'arriving' || !homeMade(bot)) {
          return 'absent'
        }
        if (deps.store().parts.bots.holdsBotId(move.botId)) {
          throw new Error('bot_move_bot_exists')
        }
      }
      await deps.queue((store) => {
        const put = (next?: BotArrivalState['state']) =>
          store.parts.bots.saveBotOfferRow('botArrival', move.moveId, next && { move, state: next })
        return save(
          store,
          () => put(decision),
          () => put(state)
        )
      })
      await settleLater(bot)
      return decision
    })

  return {
    /** Makes the pending bot with its home, or finds the one this move already made. */
    arrive: (input: BotMoveIdentity, settings: ArrivingBot): Promise<Bot | ChatMoveAnswer> =>
      inLane(async () => {
        const create = ArrivingBot.parse(settings)
        const { move, state, bot } = read(input)
        if (state === 'arrived' || state === 'cancelled') {
          return state
        }
        if (bot && homeMade(bot)) {
          return bot
        }
        if (bot) {
          // A stop cut it while its home was being made.
          await deps.removeHome(bot)
          await dropDraft(bot)
        }
        const store = deps.store()
        const sameBot = arrivingBots(store).some(
          ({ arriving }) => arriving && arrivalOf(store, arriving)?.move.botId === move.botId
        )
        if (sameBot || store.parts.bots.holdsBotId(move.botId)) {
          throw new Error('bot_move_bot_exists')
        }
        const pending = (made: Bot): Bot => ({
          ...made,
          arriving: move.moveId,
          firstRun: undefined
        })
        return deps.queue(async (store) => {
          const made = await deps.makeBot(store, create, {}, async (draft) => {
            const { bots } = store.parts
            await save(
              store,
              () => {
                bots.saveBotOfferRow('botArrival', move.moveId, { move, state: 'arriving' })
                store.saveBotOfferDraft(pending(draft))
              },
              () => {
                bots.saveBotOfferRow('botArrival', move.moveId, state && { move, state })
                store.saveBotOfferDraft({ botId: draft.id })
              }
            )
          })
          store.saveBotOfferDraft(pending(made))
          return pending(made)
        })
      }),
    /** Every later ask answers the same, whichever of the two came first. */
    open: (move: BotMoveIdentity) => decide(move, 'arrived'),
    cancel: (move: BotMoveIdentity) => decide(move, 'cancelled'),
    decision: (move: BotMoveIdentity) => inLane(async () => answerOf(read(move).state)),
    /** At start: a decision that a stop cut before the bot went live or its home was removed. */
    resume: () =>
      inLane(async () => {
        for (const bot of arrivingBots(deps.store())) {
          await settleLater(bot)
        }
      })
  }
}
