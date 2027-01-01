// A bot that moves here. Until the move is decided it is no bot and no workspace, only a folder beside
// the bots folder under an id made here, and the move's record. The decision is on disk before anything
// follows from it, so a restart does the steps still missing and never decides again.
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, realpath, rename, rmdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { z } from 'zod'
import { BOT_NAME_MAX_LENGTH, BotNameSchema, BotSchema } from '#shared/bots/core/bot-record-schemas'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { BotMoveIdentity, type BotArrivalState } from '#shared/bots/move/bot-move'
import { botFolderName } from '#shared/bots/folders/bot-folder-name'
import { BotCreate } from '#shared/rpc-contract/bots-params'
import type { ChatMoveAnswer } from '#shared/rpc-contract/chat-move/chat-move-params'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { BotControllerDependencies } from '../core/bot-controller'
import { persistBotStore, requireBotStore, type BotStore } from '../core/bot-controller-store'
import { botsHomeCreateInput } from '../core/bot-home-allocation'
import { assertBotNameFree } from '../create/bot-free-name'
import { newBotRecord } from '../create/bot-new-record'
import { botHomeFolder, generatedBotHomeFiles, writeBotHome } from '../workspaces/bot-home'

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

type Home = NonNullable<BotArrivalState['home']>
type ArrivedChat = NonNullable<BotArrivalState['chats']>[number]

function assertFree(store: BotStore, botId: string, name: string): void {
  if (store.parts.bots.hasBotId(botId)) {
    throw new Error('bot_move_bot_exists')
  }
  assertBotNameFree(store.getBotsIncludingPending(), name, null)
}

const answerOf = (row: BotArrivalState | undefined): ChatMoveAnswer =>
  !row || row.state === 'arriving' ? 'absent' : row.state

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
const isFree = (path: string) => lstat(path).then(() => false, isDefinitiveAbsence)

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

export function botArrivals(
  deps: () => BotControllerDependencies,
  /** The bots queue: one move, or one change of a bot, at a time. */
  queue: <T>(work: (store: BotStore) => Promise<T>) => Promise<T>
) {
  const settling = new Map<string, Promise<void>>()

  /** In the queue, so never a state whose save may still fail. */
  const rowOf = (moveId: string) =>
    queue(async (store) => store.parts.bots.getBotOfferRow('botArrival', moveId))

  const read = (store: BotStore, input: BotMoveIdentity) => {
    const move = BotMoveIdentity.parse(input)
    const row = store.parts.bots.getBotOfferRow('botArrival', move.moveId)
    if (row && !isDeepStrictEqual(row.move, move)) {
      throw new Error('bot_move_conflict')
    }
    return { move, row }
  }

  /** On disk, or as it was. The queue lets nobody read what is in between. */
  const save = async (store: BotStore, next: BotArrivalState) => {
    const { bots } = store.parts
    const { moveId } = next.move
    const before = bots.getBotOfferRow('botArrival', moveId)
    bots.saveBotOfferRow('botArrival', moveId, next)
    try {
      await persistBotStore(store)
    } catch (error) {
      bots.saveBotOfferRow('botArrival', moveId, before)
      await persistBotStore(store).catch(() => undefined)
      throw error
    }
  }

  /** Renames the folder into the bots folder. Once it is gone from its first place, it is the saved one. */
  const putInPlace = async (store: BotStore, row: BotArrivalState, home: Home): Promise<string> => {
    const from = home.path
    if (await isFree(from)) {
      if (home.folder) {
        return home.folder
      }
      throw new Error('bot_move_folder_missing')
    }
    const root = deps().botsRoot()
    const slug = botFolderName(home.bot.name)
    let folder = slug
    for (let n = 2; !(await isFree(join(root, folder))); n++) {
      folder = `${slug}-${n}`
    }
    await save(store, { ...row, home: { ...home, folder } })
    await rename(from, join(root, folder))
    return folder
  }

  /** Every step finds what an earlier, cut try already did. */
  const makeHome = async (store: BotStore, row: BotArrivalState, home: Home) => {
    const folder = await putInPlace(store, row, home)
    const { botsRoot, filesystem, createFolderWorkspace } = deps()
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
    const { id: folderWorkspaceId } = made ?? (await createFolderWorkspace(create))
    // Before any chat names it: the chats save on their own.
    await persistBotStore(store)
    return { ...bot, folderWorkspaceId }
  }

  /** The chats that could not be installed. They stay kept, and the old computer keeps them locked. */
  const installChats = async ({ move, chats = [] }: BotArrivalState, folderWorkspaceId: string) => {
    const left: typeof chats = []
    for (const chat of chats) {
      try {
        await deps().installArrivedChat?.(chat, `id:${folderWorkspaceKey(folderWorkspaceId)}`)
      } catch (error) {
        console.warn('[bots] could not install a chat of a bot that moved here', error)
        left.push(chat)
      }
    }
    // An installed chat has its own receipt, so a stop before the record is saved loses nothing.
    await deps().dropOtherArrivedChats?.(move.moveId, left)
    return left.length ? left : undefined
  }

  const goLive = async (row: BotArrivalState, home: Home) => {
    const { move, state } = row
    const bot = await queue((store) => makeHome(store, row, home))
    // Outside the queue: a chat's own start may ask for bots.
    const chats = await installChats(row, bot.folderWorkspaceId)
    await queue(async (store) => {
      store.saveBot({ ...bot, name: nameHere(store, bot.name) })
      store.parts.bots.saveBotOfferRow('botArrival', move.moveId, { move, state, chats })
      deps().notifyBotsWritten(true)
      await persistBotStore(store)
    })
  }

  const giveUp = async ({ move, state }: BotArrivalState, home: Home) => {
    await deps().filesystem.removeTree(home.path)
    await deps().dropOtherArrivedChats?.(move.moveId, [])
    await queue((store) => save(store, { move, state }))
  }

  /** What a decided move still has to do; what fails here is done at the next ask or start. */
  const settle = (moveId: string) =>
    runKeyedSerializedOperation(settling, moveId, async () => {
      const row = await rowOf(moveId)
      if (!row || row.state === 'arriving') {
        return
      }
      try {
        if (row.home) {
          await (row.state === 'arrived' ? goLive(row, row.home) : giveUp(row, row.home))
          return
        }
        const bot =
          row.chats &&
          requireBotStore(deps().getStore())
            .getBots()
            .find(({ id }) => id === row.move.botId)
        if (bot) {
          const chats = await installChats(row, bot.folderWorkspaceId)
          await queue((store) => save(store, { ...row, chats }))
        }
      } catch (error) {
        console.warn('[bots] could not finish a move here; the next start tries again', error)
      }
    })

  const decide = async (
    input: BotMoveIdentity,
    state: 'arrived' | 'cancelled'
  ): Promise<ChatMoveAnswer> => {
    const answer = await queue(async (store): Promise<ChatMoveAnswer> => {
      const { move, row } = read(store, input)
      if (row && row.state !== 'arriving') {
        return row.state
      }
      if (state === 'arrived') {
        if (!row?.home || (await isFree(row.home.path))) {
          return 'absent'
        }
        assertFree(store, move.botId, row.home.bot.name)
        await assertCanGoLive(row.home.path, deps().botsRoot())
      }
      await save(store, { ...row, move, state })
      return state
    })
    await settle(input.moveId)
    return answer
  }

  return {
    /** The folder the bot's files go in until the move is decided; the same one at every ask. */
    arrive: (
      input: BotMoveIdentity,
      settings: z.input<typeof ArrivingBot>
    ): Promise<{ folder: string } | { answer: ChatMoveAnswer }> =>
      queue(async (store) => {
        const { move, row } = read(store, input)
        if (row && row.state !== 'arriving') {
          return { answer: row.state }
        }
        let home = row?.home
        if (!home) {
          const { firstRun: _, ...made } = newBotRecord(ArrivingBot.parse(settings), Date.now())
          const bot = { ...made, id: move.botId, name: BotNameSchema.parse(made.name) }
          // The next start drops a bot it can't read.
          BotSchema.parse({ ...bot, folder: botFolderName(bot.name), folderWorkspaceId: 'new' })
          assertFree(store, bot.id, bot.name)
          if (store.parts.bots.getBotArrivals().some((other) => other.move.botId === move.botId)) {
            throw new Error('bot_move_bot_exists')
          }
          const { botsRoot, filesystem } = deps()
          await filesystem.makeDirectory(botsRoot())
          // Beside the real bots folder, which may be a link to another disk.
          const beside = dirname(await realpath(botsRoot()))
          home = { path: join(beside, 'arriving-bots', randomUUID()), bot }
          await save(store, { move, state: 'arriving', home })
        }
        await deps().filesystem.makeDirectory(home.path)
        return { folder: home.path }
      }),
    /** Every later ask answers the same, whichever of the two came first. */
    open: (move: BotMoveIdentity) => decide(move, 'arrived'),
    cancel: (move: BotMoveIdentity) => decide(move, 'cancelled'),
    decision: (move: BotMoveIdentity) => queue(async (store) => answerOf(read(store, move).row)),
    chatsOf: async (moveId: string) => (await rowOf(moveId))?.chats ?? [],
    /** Adds a chat whose file is kept here, or takes its newer copy. */
    keepChat: (moveId: string, chat: ArrivedChat) =>
      queue(async (store) => {
        const row = store.parts.bots.getBotOfferRow('botArrival', moveId)
        if (row?.state !== 'arriving') {
          throw new Error('bot_move_changed')
        }
        const others = (row.chats ?? []).filter(({ sessionId }) => sessionId !== chat.sessionId)
        await save(store, { ...row, chats: [...others, chat] })
      }),
    /** Tries its missing chats again, and says whether the bot is live here. */
    settled: async (moveId: string) => {
      await settle(moveId)
      const row = await rowOf(moveId)
      return row?.state === 'arrived' && !row.home
    },
    /** At start: a decided move that a stop cut. */
    resume: async () => {
      for (const { move } of requireBotStore(deps().getStore()).parts.bots.getBotArrivals()) {
        await settle(move.moveId)
      }
    }
  }
}
