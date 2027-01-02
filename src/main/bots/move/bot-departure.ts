// A bot on its way to another computer, on the one it leaves. It stays in the list, where nothing starts in it
// by itself, until the other computer has it. Once the move is open at the cloud, only the cloud knows who has
// the bot, so it works here again only when the cloud has said that the move is called off. Every state is on
// disk before anything follows from it.
import type { Bot } from '#shared/bot-types'
import type { BotDeparture, BotMoveIdentity, MovedAwayBot } from '#shared/bots/move/bot-move'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import type { BotControllerDependencies } from '../core/bot-controller'
import { persistBotStore, requireBotStore, type BotStore } from '../core/bot-controller-store'
import type { BotShareRoles } from '../team-share/bot-share-roles'
import { stepBotMove } from './bot-move-server'

const ASK_AGAIN_MS = 3_000
/** Longer than the cloud takes to hand out again what was turned away. */
const COMES_AGAIN_MS = 60_000

type Ended = 'here' | 'gone'
/** A step of an earlier move changes nothing in a later one of the same bot. */
type Move = Pick<BotMoveIdentity, 'botId' | 'moveId'>

export function botDepartures(
  deps: () => BotControllerDependencies & { shareRoles?: Pick<BotShareRoles, 'saveTeams'> },
  /** The bots queue: one change of a bot at a time. */
  queue: <T>(work: (store: BotStore) => Promise<T>) => Promise<T>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms).unref())
) {
  const lanes = new Map<string, Promise<void>>()
  const calledOff = new Map<string, Promise<Ended>>()
  const turnedAwayAt = new Map<string, number>()
  /** The moves that began since this program started. */
  const begun = new Set<string>()
  const store = () => requireBotStore(deps().getStore())
  const rowOf = (botId: string) => store().parts.bots.getBotOfferRow('botDeparture', botId)
  /** The steps of one bot's move, one at a time. */
  const inLane = <T>(botId: string, work: () => Promise<T>) =>
    runKeyedSerializedOperation(lanes, botId, work)

  /** Lists leave its home out, and a chat still open in it can go along. It stays so when the bot comes back.
   *  Only once the bot is gone for good: this closes the windows that show it. Its outside conversations went
   *  along: here they would lead to a locked chat, and keep another bot with the same one from coming. */
  const hideHome = (saved: BotStore, { folderWorkspaceId }: Bot) => {
    const home = saved.getFolderWorkspaces().find(({ id }) => id === folderWorkspaceId)
    if (home && (!home.isArchived || home.externalConversations?.length)) {
      saved.updateFolderWorkspace(home.id, { isArchived: true, externalConversations: [] })
    }
  }

  /** `instead`: only where that row still stands. */
  const save = (botId: string, row: BotDeparture | undefined, instead?: BotDeparture) =>
    queue(async (saved) => {
      const before = rowOf(botId)
      if (
        instead &&
        (before?.move.moveId !== instead.move.moveId || before.state !== instead.state)
      ) {
        return
      }
      const listed = saved.getBots().find(({ id }) => id === botId)
      if (row && row.state !== 'gone' && (!listed || listed.deleting)) {
        // Deleted meanwhile, so it goes nowhere any more.
        saved.parts.bots.saveBotOfferRow('botDeparture', botId)
        await persistBotStore(saved)
        deps().notifyBotsWritten(false)
        throw new Error('bot_move_changed')
      }
      const bot = row?.state === 'gone' ? listed : undefined
      // It may come back with another move, which then has it.
      const came = bot ? saved.parts.bots.getArrivedMoves(botId) : []
      try {
        // Its record stays beside the bots, where no list and no older Orca finds it.
        saved.parts.bots.saveBotOfferRow('botDeparture', botId, bot ? { ...row!, bot } : row)
        for (const each of came) {
          saved.parts.bots.saveBotOfferRow('botArrival', each.move.moveId, { ...each, left: true })
        }
        if (bot) {
          saved.removeBot(bot)
        }
        await persistBotStore(saved)
      } catch (error) {
        saved.parts.bots.saveBotOfferRow('botDeparture', botId, before)
        for (const each of came) {
          saved.parts.bots.saveBotOfferRow('botArrival', each.move.moveId, each)
        }
        if (bot) {
          saved.saveBot(bot)
        }
        throw error
      }
      if (bot) {
        hideHome(saved, bot)
        // Its team went along: nobody's access changed, and a bot that comes back brings its own.
        await deps()
          .shareRoles?.saveTeams(new Map([[botId, null]]), botId)
          .catch((error: unknown) => console.warn('[bots] a moved bot’s team stayed', error))
      }
      if (bot || !row || !before) {
        // Lists say that it moves. The connection to the cloud may have stayed only for this move.
        deps().notifyBotsWritten(bot !== undefined)
      }
    })

  const stay = async (botId: string, { move }: BotDeparture): Promise<Ended> => {
    await deps().unlockDepartedChats?.(move)
    await save(botId, undefined)
    deps().releaseHeldMail?.(botId)
    return 'here'
  }
  /** Tried again until it worked, also after a start. */
  const endChats = async (botId: string) => {
    const row = rowOf(botId)
    const end = deps().endDepartedChats
    if (row?.state === 'gone' && !row.chatsEnded && end) {
      await end(row.move)
      // The bot may have come back meanwhile, which took the row away.
      await save(botId, { ...row, chatsEnded: true }, row)
    }
  }
  const endedChats = (botId: string, again = 10_000): Promise<void> =>
    endChats(botId).catch((error: unknown) => {
      console.warn('[bots] could not end the chats of a bot that moved away', error)
      setTimeout(() => void endedChats(botId, Math.min(again * 2, 600_000)), again).unref()
    })
  const leave = async (botId: string, { move, label }: BotDeparture): Promise<Ended> => {
    const compare = async () => (await deps().changedInDepartingBot?.(move)) ?? null
    const left = await compare().catch((error: unknown) => {
      console.warn('[bots] could not compare a bot that moved away with its copy', error)
      return null
    })
    const isWhole = left && left.files.length + left.records.length === 0
    await save(botId, {
      move,
      state: 'gone',
      ...(label ? { label } : {}),
      ...(isWhole ? {} : { left })
    })
    await endedChats(botId)
    return 'gone'
  }

  /** Null while nobody knows. `cancel`: calls the move off unless the other computer was first. */
  const ask = ({ botId, moveId }: Move, step?: 'open' | 'cancel') =>
    inLane(botId, async (): Promise<Ended | 'open' | { refused: string } | null> => {
      let row = rowOf(botId)
      const earlier = row
      if (row?.move.moveId !== moveId) {
        return 'here'
      }
      if (row.state === 'gone') {
        return 'gone'
      }
      const cloud = deps().connectorCloud?.()
      const isIts = cloud?.signedInAccount() === row.move.account
      if (row.state === 'locked') {
        // The cloud never heard of it.
        if (step !== 'open' || !isIts) {
          return step === 'cancel' ? await stay(botId, row) : null
        }
        // Before the cloud hears of it, whose answer can get lost.
        row = { ...row, state: 'open' }
        await save(botId, row)
      }
      const { move } = row
      // Waiting for the connection takes a while, in which another account can sign in.
      const send = async () =>
        cloud?.signedInAccount() === move.account
          ? stepBotMove(cloud!, store(), move, step)
          : 'unsent'
      // The cloud knows only the bots that a hello listed. The connection then stays until the bot went or stays.
      const answer =
        cloud && isIts
          ? await (step === 'open' ? cloud.withConnection(send, { attended: true }) : send())
          : null
      if (answer === 'unsent') {
        await (earlier?.state === 'locked' && save(botId, earlier))
        return null
      }
      if (!answer || ('refused' in answer && answer.refused === 'unreachable')) {
        return null
      }
      if ('refused' in answer) {
        // A refused step changed nothing, so an earlier opening can still stand. But a cloud that is asked
        // to cancel keeps that, unless it can't open the move at all.
        const isOff = step === 'cancel' && answer.refused === 'unknown_move'
        return isOff ? await stay(botId, row) : answer
      }
      if (answer.state === 'taken') {
        return await leave(botId, row)
      }
      return answer.state === 'open' ? 'open' : await stay(botId, row)
    })

  /** Ends with the bot at work here, or with the other computer: whoever was first at the cloud. */
  const callOff = (move: Move): Promise<Ended> => {
    const running = calledOff.get(move.moveId)
    if (running) {
      return running
    }
    const run = (async () => {
      for (;;) {
        const ended = await ask(move, 'cancel').catch((error: unknown) => {
          console.warn('[bots] could not call off a move; trying again', error)
          return null
        })
        if (ended === 'here' || ended === 'gone') {
          return ended
        }
        await wait(ASK_AGAIN_MS)
      }
    })().finally(() => calledOff.delete(move.moveId))
    calledOff.set(move.moveId, run)
    return run
  }

  return {
    /** The bots that are being moved and are not decided. */
    moving: (): ReadonlySet<string> => deps().getStore()?.parts.bots.getLeavingBots() ?? new Set(),
    /** Those, and the ones that are still another owner's (bot-old-owner.ts): nothing starts in them. */
    leaving: (): ReadonlySet<string> => {
      const bots = deps().getStore()?.parts.bots
      const others = bots?.getBotOldOwners() ?? []
      const moving = bots?.getLeavingBots() ?? new Set<string>()
      return others.length > 0 ? new Set([...moving, ...others.map(([id]) => id)]) : moving
    },
    /** What the computer is called that each of them goes to. */
    labels: (): [string, string][] =>
      (deps().getStore()?.parts.bots.getBotDepartures() ?? []).flatMap(([id, { state, label }]) =>
        state === 'gone' || !label ? [] : [[id, label]]
      ),
    /** The bots that another computer has now, and what it is called. The last to go first, as another one can
     *  have had its name before. */
    movedAway: (): MovedAwayBot[] =>
      (deps().getStore()?.parts.bots.getBotDepartures() ?? [])
        .flatMap(([, { label, bot }]) => (bot ? [{ id: bot.id, name: bot.name, label }] : []))
        .toReversed(),
    /** The homes here of the bots that another computer has now. */
    movedHomes: (): string[] =>
      (deps().getStore()?.parts.bots.getBotDepartures() ?? []).flatMap(([, { state, bot }]) =>
        state === 'gone' && bot ? [bot.folderWorkspaceId] : []
      ),
    /** Whether a message that comes in for this bot isn't taken now, as the bot is being moved or went. The
     *  caller confirms nothing, so it comes again. It ends the move, which waits until the bot has answered. */
    turnsAway: (botId: string): boolean => {
      const bots = deps().getStore()?.parts.bots
      const row = bots?.getBotOfferRow('botDeparture', botId)
      if (row && row.state !== 'gone') {
        turnedAwayAt.set(botId, Date.now())
        void callOff(row.move)
      }
      return (row ?? bots?.getBotOfferRow('botOldOwner', botId)) !== undefined
    },
    /** The move that it is in, undecided. */
    moveOf: (botId: string): BotMoveIdentity | undefined => {
      const row = deps().getStore()?.parts.bots.getBotOfferRow('botDeparture', botId)
      return row && row.state !== 'gone' ? row.move : undefined
    },
    /** Calls off the move that it is in for this offer. */
    stop: async (botId: string, offerId: string): Promise<void> => {
      const row = rowOf(botId)
      if (row?.move.taker?.offerId === offerId && row.state !== 'gone') {
        await callOff(row.move)
      }
    },
    lock: (move: BotMoveIdentity, label: string) =>
      inLane(move.botId, async () => {
        const row = rowOf(move.botId)
        if (row?.move.moveId === move.moveId && row.state === 'locked') {
          // Asked again, as the answer got lost.
          begun.add(move.moveId)
          return
        }
        if (row || store().parts.bots.getBotOfferRow('botOldOwner', move.botId)) {
          throw new Error('bot_move_changed')
        }
        begun.add(move.moveId)
        if (Date.now() - (turnedAwayAt.get(move.botId) ?? 0) < COMES_AGAIN_MS) {
          throw new Error('bot_move_busy')
        }
        // One without an account, or whose cloud knows no moves, could never be opened or called off.
        const cloud = deps().connectorCloud?.()
        const isIts = cloud?.signedInAccount() === move.account
        const known = cloud && isIts ? await stepBotMove(cloud, store(), move) : null
        if (!known || !('refused' in known) || known.refused !== 'unknown_move') {
          throw new Error('bot_move_unreachable')
        }
        await save(move.botId, { move, state: 'locked', label })
      }),
    /** Whether this move still holds its bot: a message may have ended that, or is about to. */
    holds: ({ botId, moveId }: Move): boolean => {
      const row = rowOf(botId)
      return row?.move.moveId === moveId && row.state === 'locked' && !calledOff.has(moveId)
    },
    /** Runs `save`, which locks a chat, while the move still holds its bot: calling it off waits for that, and
     *  then finds the lock. Null once the move holds it no more. */
    lockChat: async <T>(moveId: string, save: () => Promise<T>): Promise<T | null> => {
      const held = () =>
        store()
          .parts.bots.getBotDepartures()
          .find(([, { move, state }]) => move.moveId === moveId && state === 'locked')?.[0]
      const botId = held()
      return botId === undefined ? null : inLane(botId, async () => (held() ? save() : null))
    },
    /** Says that the other computer may take it, and later how that stands. */
    open: (move: Move) => ask(move, 'open'),
    hear: (move: Move) => ask(move),
    /** What the other computer doesn't have of a bot that went. */
    leftBehind: (botId: string) => rowOf(botId)?.left,
    callOff,
    /** At start, when nothing of before copies any more: such a move is called off unless the bot went. */
    resume: (): void => {
      for (const [botId, { state, move, bot }] of store().parts.bots.getBotDepartures()) {
        if (state === 'gone') {
          void (bot && hideHome(store(), bot))
          void inLane(botId, () => endedChats(botId))
        } else if (!begun.has(move.moveId)) {
          void callOff(move)
        }
      }
    }
  }
}
