// A bot that moves here. Until the move is decided it is no bot and no workspace, only a folder beside
// the bots folder under an id made here, and the move's record. The decision is on disk before anything
// follows from it, so a restart does the steps still missing and never decides again.
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, realpath, rename, rmdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { z } from 'zod'
import type { Bot } from '#shared/bot-types'
import { BOT_NAME_MAX_LENGTH, BotNameSchema, BotSchema } from '#shared/bots/core/bot-record-schemas'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { BotMoveIdentity, type BotArrivalState } from '#shared/bots/move/bot-move'
import { botFolderName } from '#shared/bots/folders/bot-folder-name'
import { ArrivingBot } from '#shared/rpc-contract/bot-move-step'
import {
  isSameChatMove,
  type ChatMoveAnswer
} from '#shared/rpc-contract/chat-move/chat-move-params'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { BotControllerDependencies } from '../core/bot-controller'
import { persistBotStore, requireBotStore, type BotStore } from '../core/bot-controller-store'
import { botsHomeCreateInput } from '../core/bot-home-allocation'
import { assertBotNameFree } from '../create/bot-free-name'
import type { UnpackedHome } from './bot-move-folder'
import { stepBotMove } from './bot-move-server'
import { newBotRecord } from '../create/bot-new-record'
import { botHomeFolder, generatedBotHomeFiles, writeBotHome } from '../workspaces/bot-home'

const ASK_AGAIN_MS = 3_000

type MovedRecords = Awaited<ReturnType<NonNullable<BotControllerDependencies['writeMovedRecords']>>>
type Home = NonNullable<BotArrivalState['home']>
type ArrivedChat = NonNullable<BotArrivalState['chats']>[number]

/** Each copy of the bot's files has its own folder, with the home and the records. */
const copyIn = (path: string, copy: number) => join(path, `copy-${copy}`)
/** Null until the bot's files are here. */
const homeIn = (path: string, { copy }: Home) => (copy ? join(copyIn(path, copy), 'home') : null)
const chatIn = (path: string, { file }: ArrivedChat) => join(path, 'chats', file.id)

function assertFree(store: BotStore, botId: string, name: string): void {
  if (store.parts.bots.hasBotId(botId)) {
    throw new Error('bot_move_bot_exists')
  }
  assertBotNameFree(store.getBotsIncludingPending(), name, null)
}

/** Arrived only once the bot is saved here; until then an ask finishes it and a cancel comes too late. */
const answerOf = (row: BotArrivalState | undefined): ChatMoveAnswer =>
  !row || row.state === 'arriving' || (row.state === 'arrived' && row.home) ? 'absent' : row.state

/** A name taken only after the decision, when it is too late to refuse, gets a number. */
function nameHere(store: BotStore, name: string): string {
  const taken = new Set(store.getBotsIncludingPending().map((bot) => bot.name.toLowerCase()))
  let free = name
  for (let n = 2; taken.has(free.toLowerCase()); n++) {
    free = `${name.slice(0, BOT_NAME_MAX_LENGTH - 8)} ${n}`
  }
  return free
}

/** Nothing is there, not even a link that leads nowhere. */
const isFree = (path: string) =>
  lstat(path).then(
    () => false,
    (error: unknown) => {
      // A folder that can't be read is no answer; a search for a free name would never end.
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      return true
    }
  )

/** What a go-live cannot get past, now or at any later start, is refused while nothing is decided. */
async function assertCanGoLive(path: string, botsRoot: string): Promise<void> {
  const isFolder = async (at: string) => (await lstat(at)).isDirectory()
  const memory = join(path, 'memory')
  if (!(await isFolder(path)) || !((await isFree(memory)) || (await isFolder(memory)))) {
    throw new Error('bot_move_folder_unusable')
  }
  // Another disk, or a folder nothing can be added to, refuses this rename as it would the real one.
  const probe = join(dirname(path), randomUUID())
  const there = join(botsRoot, basename(probe))
  await mkdir(probe)
  await rename(probe, there).catch(async (cause: unknown) => {
    await rmdir(probe)
    throw new Error('bot_move_folder_unusable', { cause })
  })
  await rmdir(there)
}

function assertCopy(ok: unknown): asserts ok {
  if (!ok) {
    throw new Error('bot_move_changed')
  }
}

/** Once the cloud was asked, the copy that was checked before is the one that may have to live here. */
function assertCopyMayChange(row: BotArrivalState | undefined): void {
  assertCopy(!row?.asked || row.state !== 'arriving')
}

const copyOf = ({ path, home, chats }: BotArrivalState) => ({ path, home, chats })

/** On disk, or as it was. The queue lets nobody read what is in between. */
async function save(
  store: BotStore,
  next: BotArrivalState,
  bot?: Bot,
  /** Writes what may only be here with the bot; a later try writes it again. */
  keep?: () => () => void
): Promise<void> {
  const { bots } = store.parts
  const { moveId } = next.move
  const before = bots.getBotOfferRow('botArrival', moveId)
  if (before && next.state === 'arriving' && !isDeepStrictEqual(copyOf(before), copyOf(next))) {
    assertCopyMayChange(before)
  }
  // Else another try took its copy over, or it was given up, while this was on its way.
  assertCopy(!before || before.state === 'arriving' || next.state !== 'arriving')
  const left = bot && bots.getBotOfferRow('botDeparture', bot.id)
  let undo: (() => void) | undefined
  try {
    bots.saveBotOfferRow('botArrival', moveId, next)
    if (bot) {
      // It may have been here before: then what it left here is its own again, and goes for what it brings.
      bots.saveBotOfferRow('botDeparture', bot.id)
      store.saveBot(bot)
    }
    undo = keep?.()
    await persistBotStore(store)
  } catch (error) {
    bots.saveBotOfferRow('botArrival', moveId, before)
    if (bot) {
      store.removeBot(bot)
    }
    undo?.()
    if (bot) {
      bots.saveBotOfferRow('botDeparture', bot.id, left)
    }
    await persistBotStore(store).catch(() => undefined)
    throw error
  }
}

function readMove(store: BotStore, input: BotMoveIdentity) {
  const move = BotMoveIdentity.parse(input)
  const row = store.parts.bots.getBotOfferRow('botArrival', move.moveId)
  if (row && !isDeepStrictEqual(row.move, move)) {
    throw new Error('bot_move_conflict')
  }
  return { move, row }
}

/** The chats that could not be installed. They stay here, and the old computer keeps them locked. */
async function installChats(
  deps: BotControllerDependencies,
  path: string,
  chats: ArrivedChat[],
  folderWorkspaceId: string
) {
  const worktree = `id:${folderWorkspaceKey(folderWorkspaceId)}`
  const left: ArrivedChat[] = []
  for (const chat of chats) {
    try {
      await deps.installArrivedChat?.(chat, chatIn(path, chat), worktree)
    } catch (error) {
      console.warn('[bots] could not install a chat of a bot that moved here', error)
      left.push(chat)
    }
  }
  return left
}

export function botArrivals(
  deps: () => BotControllerDependencies,
  /** The bots queue: one move, or one change of a bot, at a time. */
  queue: <T>(work: (store: BotStore) => Promise<T>) => Promise<T>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms).unref())
) {
  const lanes = new Map<string, Promise<void>>()
  /** Everything one move does, one thing at a time. */
  const inLane = <T>(moveId: string, work: () => Promise<T>) =>
    runKeyedSerializedOperation(lanes, moveId, work)

  /** In the queue, so never a state whose save may still fail. */
  const rowOf = (moveId: string) =>
    queue(async (store) => store.parts.bots.getBotOfferRow('botArrival', moveId))

  /** Renames the home into the bots folder. Once it is gone from its first place, it is the saved one. */
  const putInPlace = async (
    store: BotStore,
    row: BotArrivalState,
    path: string,
    home: Home
  ): Promise<string> => {
    const from = homeIn(path, home)
    if (!from || (await isFree(from))) {
      if (home.folder) {
        return home.folder
      }
      throw new Error('bot_move_folder_missing')
    }
    const root = deps().botsRoot()
    const slug = botFolderName(home.bot.name)
    // Also the folder of a bot whose folder is missing: it is still that bot's.
    const taken = new Set(store.getBotsIncludingPending().map((bot) => bot.folder))
    let folder = slug
    for (let n = 2; taken.has(folder) || !(await isFree(join(root, folder))); n++) {
      folder = `${slug}-${n}`
    }
    await save(store, { ...row, home: { ...home, folder } })
    await rename(from, join(root, folder))
    return folder
  }

  /** Every step finds what an earlier, cut try already did. */
  const makeHome = async (
    store: BotStore,
    row: BotArrivalState,
    path: string,
    home: Home
  ): Promise<Bot> => {
    const folder = await putInPlace(store, row, path, home)
    const { botsRoot, filesystem, createFolderWorkspace } = deps()
    // After a stop the folder may have been deleted, and its name taken.
    if (store.getBotsIncludingPending().some((other) => other.folder === folder)) {
      throw new Error('bot_move_folder_missing')
    }
    const folderPath = botHomeFolder({ folder }, botsRoot())
    const name = nameHere(store, home.bot.name)
    const bot = { ...home.bot, name, folder, folderWorkspaceId: '', updatedAt: Date.now() }
    for (const file of generatedBotHomeFiles(bot)) {
      // Made new: one that came along may be a link out of this folder.
      await filesystem.removeTree(join(folderPath, file.path))
    }
    await writeBotHome(filesystem, folderPath, bot)
    const create = botsHomeCreateInput(store, botsRoot(), { name, folderPath, agent: bot.agent })
    const made = store
      .getFolderWorkspaces()
      .find(
        (entry) =>
          !entry.connectionId &&
          entry.projectGroupId === create.projectGroupId &&
          entry.folderPath === folderPath
      )
    // The name may have been taken since.
    if (made) {
      store.updateFolderWorkspace(made.id, { name })
    }
    const { id: folderWorkspaceId } = made ?? (await createFolderWorkspace(create))
    // Before any chat names it: the chats save on their own.
    await persistBotStore(store)
    return { ...bot, folderWorkspaceId }
  }

  /** What a decided move still has to do; what fails here is done at the next ask or start. */
  const settle = async (moveId: string) => {
    const row = await rowOf(moveId)
    if (!row?.path || row.state === 'arriving') {
      return
    }
    const { move, state, path, home, chats = [] } = row
    try {
      let left: ArrivedChat[] = []
      let made: Bot | undefined
      let here: Bot | undefined
      let its: MovedRecords | undefined
      if (state === 'arrived') {
        const live = await queue(async (store) =>
          store.getBots().find(({ id }) => id === move.botId)
        )
        made = live || !home ? undefined : await queue((store) => makeHome(store, row, path, home))
        here = live ?? made
        if (made && home?.copy) {
          const moved = Object.fromEntries(chats.map((c) => [c.sessionId, c.targetSessionId]))
          const records = join(copyIn(path, home.copy), 'records')
          // The home is made, so its chats find a bot; its settings are saved with it below.
          const { folderWorkspaceId } = made
          its = await deps().writeMovedRecords?.(move, records, moved, folderWorkspaceId)
          made = { ...made, ...its?.settings }
        }
        // Outside the bots queue: a chat's own start may ask for bots. No bot: it was deleted here.
        left = here ? await installChats(deps(), path, chats, here.folderWorkspaceId) : []
      }
      // The bot before its files go: a later try then needs only the chats that are left.
      await queue(async (store) => {
        const bot = made && { ...made, name: nameHere(store, made.name) }
        if (bot) {
          // Again, with its settings and the name it gets.
          await writeBotHome(deps().filesystem, botHomeFolder(bot, deps().botsRoot()), bot)
        }
        await save(
          store,
          { move, state, path, ...(left.length ? { chats: left } : {}) },
          bot,
          its?.keep
        )
        if (bot) {
          deps().notifyBotsWritten(true)
          its?.live()
        }
      })
      if (!left.length) {
        if (here) {
          // Only now: a card whose chat isn't here is given up for good.
          await deps().openMovedCards?.(move.botId)
        }
        // Never the files of another try, whatever this row says.
        const isOthers = await queue(async (store) => lastTry(store, move)?.path === path)
        await (isOthers || deps().filesystem.removeTree(path))
        await queue((store) => save(store, { move, state }))
      }
    } catch (error) {
      console.warn('[bots] could not finish a move here; the next start tries again', error)
    }
  }

  /** Nothing of a bot is taken for another account than the move's. */
  const assertSignedInFor = ({ account }: BotMoveIdentity) => {
    if (deps().connectorCloud?.()?.signedInAccount() !== account) {
      throw new Error('bot_move_other_account')
    }
  }

  const lastTry = (store: BotStore, { botId, moveId }: BotMoveIdentity) =>
    store.parts.bots
      .getBotArrivals()
      .find(
        ({ move, state }) => move.botId === botId && move.moveId !== moveId && state !== 'cancelled'
      )

  const makeRoom = async (
    store: BotStore,
    input: BotMoveIdentity,
    settings: z.input<typeof ArrivingBot>
  ): Promise<{ answer: ChatMoveAnswer; copy?: number }> => {
    const { move, row } = readMove(store, input)
    if (row && row.state !== 'arriving') {
      return { answer: answerOf(row) }
    }
    const copyAt = ({ home }: BotArrivalState) => (home?.copy ? { copy: home.copy } : {})
    if (row?.path) {
      return { answer: 'absent', ...copyAt(row) }
    }
    assertSignedInFor(move)
    const { firstRun: _, ...made } = newBotRecord(ArrivingBot.parse(settings), Date.now())
    const bot = { ...made, id: move.botId, name: BotNameSchema.parse(made.name) }
    // The next start drops a bot it can't read.
    BotSchema.parse({ ...bot, folder: botFolderName(bot.name), folderWorkspaceId: 'new' })
    assertFree(store, bot.id, bot.name)
    const { bots } = store.parts
    const last = lastTry(store, move)
    if (last) {
      if (!last.home || !last.path || last.state !== 'arriving') {
        throw new Error('bot_move_bot_exists')
      }
      if (last.asked) {
        // The cloud says that it is still open: its old computer is about to call it off.
        throw new Error('bot_move_busy')
      }
      const home = { bot, ...copyAt(last) }
      // In one write: with two rows for one folder, the end of one would take the other's files.
      await save(store, { move, state: 'arriving', path: last.path, home }, undefined, () => {
        bots.saveBotOfferRow('botArrival', last.move.moveId, {
          move: last.move,
          state: 'cancelled'
        })
        return () => bots.saveBotOfferRow('botArrival', last.move.moveId, last)
      })
      // Each try sends its chats anew.
      await deps()
        .filesystem.removeTree(join(last.path, 'chats'))
        .catch(() => undefined)
      return { answer: 'absent', ...copyAt(last) }
    }
    const { botsRoot, filesystem } = deps()
    await filesystem.makeDirectory(botsRoot())
    // Beside the real bots folder, which may be a link to another disk.
    const beside = dirname(await realpath(botsRoot()))
    const path = join(beside, 'arriving-bots', randomUUID())
    await save(store, { move, state: 'arriving', path, home: { bot } })
    return { answer: 'absent' }
  }

  /** Saves `next` where the bot can live here now. */
  const saveReady = async (store: BotStore, row: BotArrivalState | undefined, next: object) => {
    const home = row?.path && row.home && homeIn(row.path, row.home)
    if (!home || (await isFree(home))) {
      return false
    }
    assertFree(store, row.move.botId, row.home!.bot.name)
    await assertCanGoLive(home, deps().botsRoot())
    await save(store, { ...row, ...next })
    return true
  }

  /** What the cloud says of a move it was asked to give to this computer. Null while nobody knows. */
  const ask = async (row: BotArrivalState, step?: 'take') => {
    const cloud = deps().connectorCloud?.()
    if (!cloud || cloud.signedInAccount() !== row.move.account) {
      return null
    }
    const answer = await stepBotMove(cloud, requireBotStore(deps().getStore()), row.move, step)
    if ('refused' in answer && answer.refused !== 'unknown_move') {
      return answer.refused === 'unreachable' ? null : answer
    }
    if ('refused' in answer || answer.state !== 'open') {
      const state = 'here' in answer && answer.here ? 'arrived' : 'cancelled'
      await queue((store) => save(store, { ...row, state }))
    }
    return answer
  }

  const decide = (input: BotMoveIdentity, state: 'arrived' | 'cancelled') =>
    inLane(input.moveId, async (): Promise<ChatMoveAnswer> => {
      const asked = await queue(async (store) => {
        const { move, row } = readMove(store, input)
        if (row && row.state !== 'arriving') {
          return undefined
        }
        if (row?.asked) {
          return row
        }
        await (state === 'arrived'
          ? saveReady(store, row, { state })
          : save(store, { ...row, move, state }))
        return undefined
      })
      if (asked) {
        await ask(asked)
      }
      await settle(input.moveId)
      return answerOf(await rowOf(input.moveId))
    })

  const askUntilDecided = async (moveId: string) => {
    const isOpen = async () => {
      const row = await rowOf(moveId)
      return row?.state === 'arriving' && row.asked !== undefined
    }
    for (let ms = ASK_AGAIN_MS; await isOpen(); ms = Math.min(ms * 2, 60_000)) {
      await inLane(moveId, async () => {
        const row = await rowOf(moveId)
        if (row?.state === 'arriving') {
          await ask(row)
          await settle(moveId)
        }
      }).catch((error: unknown) =>
        console.warn('[bots] could not ask who has a bot that moves here; trying again', error)
      )
      if (await isOpen()) {
        await wait(ms)
      }
    }
  }
  const asking = new Set<string>()
  /** In the background, until the cloud has said who has the bot. */
  const keepAsking = (moveId: string) => {
    if (!asking.has(moveId)) {
      asking.add(moveId)
      void askUntilDecided(moveId)
        .catch((error: unknown) => console.warn('[bots] no longer asks who has a bot', error))
        .finally(() => asking.delete(moveId))
    }
  }

  return {
    /** Makes room for the bot's files and chats until the move is decided. A new try takes over what the last
     *  one left here, and hears which copy of the files that is. */
    arrive: async (
      input: BotMoveIdentity,
      settings: z.input<typeof ArrivingBot>
    ): Promise<{ answer: ChatMoveAnswer; copy?: number }> => {
      const { move } = await queue(async (store) => readMove(store, input))
      const lastId = await queue(async (store) => lastTry(store, move)?.move.moveId)
      // What the last try still does is done first: both use its folder.
      return inLane(lastId ?? move.moveId, async () => {
        const last = lastId === undefined ? undefined : await rowOf(lastId)
        if (last?.asked && last.state === 'arriving' && (await ask(last)) === null) {
          throw new Error('bot_move_unreachable')
        }
        await (last && settle(last.move.moveId))
        return queue((store) => makeRoom(store, input, settings))
      })
    },
    /** Every later ask answers the same, whichever of the two came first. */
    open: (move: BotMoveIdentity) => decide(move, 'arrived'),
    /** Takes the bot at the cloud, which both computers then go by. `refused`: not now, and nothing changed.
     *  'absent' while nobody knows, which is asked again until it is decided. */
    take: (input: BotMoveIdentity) =>
      inLane(input.moveId, async (): Promise<ChatMoveAnswer | { refused: string }> => {
        let before: BotArrivalState | undefined
        // On disk before the cloud hears of it, whose answer can get lost.
        const row = await queue(async (store) => {
          const { move, row: saved } = readMove(store, input)
          if (saved && saved.state !== 'arriving') {
            return undefined
          }
          before = saved
          if (!saved?.asked) {
            assertSignedInFor(move)
            assertCopy(await saveReady(store, saved, { asked: true }))
          }
          return store.parts.bots.getBotOfferRow('botArrival', move.moveId)
        })
        const answer = row && (await ask(row, 'take'))
        if (answer && 'refused' in answer && answer.refused !== 'unknown_move') {
          // As before this ask: free to change again, unless an earlier one can still get there.
          const earlier = before
          await (earlier && queue((store) => save(store, earlier)))
          return answer
        }
        await settle(input.moveId)
        if (answer === null) {
          keepAsking(input.moveId)
        }
        return answerOf(await rowOf(input.moveId))
      }),
    cancel: (move: BotMoveIdentity) => decide(move, 'cancelled'),
    decision: (move: BotMoveIdentity) =>
      queue(async (store) => answerOf(readMove(store, move).row)),
    /** Takes the bot's files, or a newer copy of them, which `unpack` puts where it is told. */
    keepHome: <T>(
      input: BotMoveIdentity,
      copy: number,
      unpack: (home: string, records: string, earlier?: UnpackedHome) => Promise<T>
    ) =>
      inLane(input.moveId, async () => {
        const { row } = await queue(async (store) => readMove(store, input))
        const { path, state, home } = row ?? {}
        assertCopy(path && home && state === 'arriving' && copy > (home.copy ?? 0))
        assertSignedInFor(input)
        const to = copyIn(path, copy)
        const { filesystem } = deps()
        // What an earlier, cut try left.
        await filesystem.removeTree(to)
        await filesystem.makeDirectory(to)
        try {
          const before = homeIn(path, home)
          const earlier = home.copy && before ? { copy: home.copy, home: before } : undefined
          const unpacked = await unpack(join(to, 'home'), join(to, 'records'), earlier)
          // The save switches to the new folder.
          await queue((store) => save(store, { ...row!, home: { ...home, copy } }))
          const older = home.copy && copyIn(path, home.copy)
          await (older && filesystem.removeTree(older).catch(() => undefined))
          return unpacked
        } catch (error) {
          await filesystem.removeTree(to).catch(() => undefined)
          throw error
        }
      }),
    /** Takes a chat or its newer copy, whose file `take` puts where it is told; once the bot is here,
     *  only the same copy of a chat still missing, whose file may be lost or damaged. */
    keepChat: (moveId: string, chat: ArrivedChat, take: (to: string) => Promise<void>) =>
      inLane(moveId, async () => {
        const row = await rowOf(moveId)
        const { path, state, chats = [] } = row ?? {}
        const kept = chats.find(({ sessionId }) => sessionId === chat.sessionId)
        const others = chats.filter((other) => other !== kept)
        const { copy } = chat
        const newer = state === 'arriving' && (copy ?? 0) >= (kept?.copy ?? 0)
        assertCopy(
          path &&
            (kept ? isSameChatMove(newer ? { ...kept, copy } : kept, chat) : newer) &&
            state !== 'cancelled' &&
            !others.some(({ file }) => file.id === chat.file.id)
        )
        // Here already, as the file of a kept chat is written in its place.
        assertCopyMayChange(row)
        if (row?.state === 'arriving') {
          assertSignedInFor(row.move)
        }
        const at = chatIn(path, chat)
        // Sent again once the bot is here, the kept file is no good, whatever it looks like.
        const same = state === 'arriving' && isDeepStrictEqual(kept?.file, chat.file)
        if (!same || (await isFree(at))) {
          await take(at)
        }
        // The save switches to the new file; the older one goes with the folder.
        await queue((store) => save(store, { ...row!, chats: [...others, chat] }))
      }),
    /** Tries what is missing again, and says whether the bot is live here. */
    settled: (moveId: string) =>
      inLane(moveId, async () => {
        await settle(moveId)
        return answerOf(await rowOf(moveId)) === 'arrived'
      }),
    /** At start: a decided move that a stop cut, and one that only the cloud knows the end of. Any other is
     *  over: the desktop that drove it lost this computer. */
    resume: async () => {
      for (const { move, asked, state } of requireBotStore(
        deps().getStore()
      ).parts.bots.getBotArrivals()) {
        await (asked || state !== 'arriving'
          ? inLane(move.moveId, () => settle(move.moveId))
          : decide(move, 'cancelled'))
        keepAsking(move.moveId)
      }
    }
  }
}
