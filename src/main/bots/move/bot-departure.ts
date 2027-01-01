// A bot on its way to another computer, on the one it leaves. It is locked from the last copy on: whoever
// uses it calls the move off. Once the move is open at the cloud, only the cloud knows who has the bot, so a
// use starts here only when the cloud has said that the move is called off. Every state is on disk before
// anything follows from it.
import type { BotDeparture, BotMoveIdentity } from '#shared/bots/move/bot-move'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import type { BotControllerDependencies } from '../core/bot-controller'
import { persistBotStore, requireBotStore, type BotStore } from '../core/bot-controller-store'
import { stepBotMove } from './bot-move-server'

/** How long a use waits for the cloud before it is refused, as one on a computer that isn't there. */
const USE_WAIT_MS = 10_000
const ASK_AGAIN_MS = 3_000
/** A command that only looks would call a move off for ever. */
const LOGGED_FROM = 3

type Ended = 'here' | 'gone'

export function botDepartures(
  deps: () => BotControllerDependencies,
  /** The bots queue: one change of a bot at a time. */
  queue: <T>(work: (store: BotStore) => Promise<T>) => Promise<T>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms))
) {
  const lanes = new Map<string, Promise<void>>()
  const calledOff = new Map<string, Promise<Ended>>()
  /** The commands that called a bot's moves off, one after the other. */
  const usedBy = new Map<string, string[]>()
  const store = () => requireBotStore(deps().getStore())
  const rowOf = (botId: string) => store().parts.bots.getBotOfferRow('botDeparture', botId)
  /** The steps of one bot's move, one at a time. */
  const inLane = <T>(botId: string, work: () => Promise<T>) =>
    runKeyedSerializedOperation(lanes, botId, work)

  const save = (botId: string, row: BotDeparture | undefined) =>
    queue(async (saved) => {
      const before = rowOf(botId)
      const bot = before && saved.getBots().find(({ id }) => id === botId)
      try {
        saved.parts.bots.saveBotOfferRow('botDeparture', botId, row)
        if (row?.state === 'gone' && bot) {
          saved.removeBot(bot)
        }
        await persistBotStore(saved)
      } catch (error) {
        saved.parts.bots.saveBotOfferRow('botDeparture', botId, before)
        if (bot) {
          saved.saveBot(bot)
        }
        throw error
      }
      if (row?.state === 'gone') {
        deps().notifyBotsWritten(true)
      }
    })

  const stay = async (botId: string, { move }: BotDeparture): Promise<Ended> => {
    await deps().endDepartedChats?.(move, 'cancelled')
    await save(botId, undefined)
    return 'here'
  }
  const leave = async (botId: string, { move }: BotDeparture): Promise<Ended> => {
    // Its record stays beside the bots, where no list and no older Orca finds it.
    const bot = store()
      .getBots()
      .find(({ id }) => id === botId)
    await save(botId, { move, state: 'gone', bot })
    usedBy.delete(botId)
    await deps().endDepartedChats?.(move, 'arrived')
    return 'gone'
  }

  /** Null while nobody knows. `cancel`: calls the move off unless the other computer was first. */
  const ask = (botId: string, step?: 'open' | 'cancel') =>
    inLane(botId, async (): Promise<Ended | 'open' | null> => {
      const row = rowOf(botId)
      if (!row || row.state === 'gone') {
        return row ? 'gone' : 'here'
      }
      if (row.state === 'locked') {
        if (step !== 'open') {
          return step ? await stay(botId, row) : null
        }
        // Before the cloud hears of it, whose answer can get lost.
        await save(botId, { ...row, state: 'open' })
      }
      const cloud = deps().connectorCloud?.()
      const answer = cloud && (await stepBotMove(cloud, store(), row.move, step))
      if (!answer || ('refused' in answer && answer.refused === 'unreachable')) {
        return null
      }
      if ('state' in answer && answer.state === 'taken') {
        return await leave(botId, { ...row, state: 'open' })
      }
      // The cloud doesn't know it, or has called it off: it can't be taken any more.
      const isOpen = 'state' in answer && answer.state === 'open'
      return isOpen ? 'open' : await stay(botId, row)
    })

  /** `command`: the use that does it, none where a person cancels. */
  const callOff = (botId: string, command?: string): Promise<Ended> => {
    const running = calledOff.get(botId)
    if (running) {
      return running
    }
    const uses = command ? [...(usedBy.get(botId) ?? []), command] : []
    usedBy.set(botId, uses)
    if (uses.length >= LOGGED_FROM) {
      console.warn(`[bots] a move was called off ${uses.length} times in a row, by`, uses.slice(-9))
    }
    const run = (async () => {
      for (;;) {
        const ended = await ask(botId, 'cancel').catch((error: unknown) => {
          console.warn('[bots] could not call off a move; trying again', error)
          return null
        })
        if (ended === 'here' || ended === 'gone') {
          return ended
        }
        await wait(ASK_AGAIN_MS)
      }
    })().finally(() => calledOff.delete(botId))
    calledOff.set(botId, run)
    return run
  }

  return {
    /** The bots that are being moved and are still here. */
    leaving: (): string[] =>
      (deps().getStore()?.parts.bots.getBotDepartures() ?? []).flatMap(([botId, { state }]) =>
        state === 'gone' ? [] : [botId]
      ),
    lock: (move: BotMoveIdentity) =>
      inLane(move.botId, async () => {
        if (rowOf(move.botId)?.state) {
          throw new Error('bot_move_changed')
        }
        await save(move.botId, { move, state: 'locked' })
      }),
    /** Says that the other computer may take it, and later how that stands. */
    open: (botId: string) => ask(botId, 'open'),
    hear: (botId: string) => ask(botId),
    callOff,
    /** Before every use of the bot. A use it refuses has not run, and the move is called off all the same. */
    free: async (botId: string, command: string): Promise<void> => {
      if (!rowOf(botId)) {
        return
      }
      const ended = await Promise.race([
        callOff(botId, command),
        wait(USE_WAIT_MS).then(() => null)
      ])
      if (ended !== 'here') {
        throw new Error(ended === 'gone' ? 'bot_not_found' : 'bot_moving')
      }
    },
    /** At start, when nothing copies any more: the move is called off unless the bot went. */
    resume: (): void => {
      for (const [botId] of store().parts.bots.getBotDepartures()) {
        void callOff(botId)
      }
    }
  }
}
