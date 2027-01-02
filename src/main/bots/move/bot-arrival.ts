// A bot that moves here. Until the move is decided it is no bot and no workspace, only a folder beside
// the bots folder under an id made here, and the move's record. The decision is on disk before anything
// follows from it, so a restart does the steps still missing and never decides again.
import { randomUUID } from 'node:crypto'
import { lstat, realpath, rename, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { z } from 'zod'
import { BOT_NAME_MAX_LENGTH, BotNameSchema, BotSchema } from '#shared/bots/core/bot-record-schemas'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { BotMoveIdentity, type BotArrivalState } from '#shared/bots/move/bot-move'
import { botFolderName } from '#shared/bots/folders/bot-folder-name'
import { BotCreate } from '#shared/rpc-contract/bots-params'
import type { ChatMoveAnswer } from '#shared/rpc-contract/chat-move/chat-move-params'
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
  // A rename can't leave its disk.
  if ((await stat(path)).dev !== (await stat(botsRoot)).dev) {
    throw new Error('bot_move_other_disk')
  }
}

export function botArrivals(
  deps: () => BotControllerDependencies,
  /** The bots queue: one move, or one change of a bot, at a time. */
  queue: <T>(work: (store: BotStore) => Promise<T>) => Promise<T>
) {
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

  /** Every step finds what an earlier, cut try already did; the bot is saved last. */
  const goLive = async (
    store: BotStore,
    { move, state, home }: BotArrivalState & { home: Home }
  ) => {
    const folder = await putInPlace(store, { move, state }, home)
    const { botsRoot, filesystem, createFolderWorkspace, notifyBotsWritten } = deps()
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
    store.saveBot({ ...bot, folderWorkspaceId })
    store.parts.bots.saveBotOfferRow('botArrival', move.moveId, { move, state })
    notifyBotsWritten(true)
    await persistBotStore(store)
  }

  /** What a decided move still has to do; what fails here is done at the next ask or start. */
  const settle = async (store: BotStore, row: BotArrivalState) => {
    const { home } = row
    if (!home || row.state === 'arriving') {
      return
    }
    try {
      if (row.state === 'arrived') {
        await goLive(store, { ...row, home })
      } else {
        await deps().filesystem.removeTree(home.path)
        await save(store, { move: row.move, state: row.state })
      }
    } catch (error) {
      console.warn('[bots] could not finish a move here; the next start tries again', error)
    }
  }

  const decide = (input: BotMoveIdentity, state: 'arrived' | 'cancelled') =>
    queue(async (store): Promise<ChatMoveAnswer> => {
      const { move, row } = read(store, input)
      if (row && row.state !== 'arriving') {
        await settle(store, row)
        return row.state
      }
      if (state === 'arrived') {
        if (!row?.home || (await isFree(row.home.path))) {
          return 'absent'
        }
        assertFree(store, move.botId, row.home.bot.name)
        await assertCanGoLive(row.home.path, deps().botsRoot())
      }
      const decided = { ...row, move, state }
      await save(store, decided)
      await settle(store, decided)
      return state
    })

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
    /** At start: a decided move that a stop cut. */
    resume: async () => {
      if (!requireBotStore(deps().getStore()).parts.bots.getBotArrivals().length) {
        return
      }
      await queue(async (store) => {
        for (const row of store.parts.bots.getBotArrivals()) {
          await settle(store, row)
        }
      })
    }
  }
}
