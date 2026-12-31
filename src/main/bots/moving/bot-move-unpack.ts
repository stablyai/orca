// Lays a package's home, chats, rows and schedules under the new bot, which stays paused. Each change
// is recorded before it is made, so an unpack that stopped is taken back exactly.
import { randomUUID } from 'node:crypto'
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import { BOT_AVATAR_FILE } from '#shared/bot-avatar'
import type { Bot } from '#shared/bot-types'
import { copyPath } from '#shared/copy-path'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { closeBotSession } from '../chats/bot-chat-replacement'
import { botHomeFolder, localBotHomeFilesystem, writeBotHome } from '../workspaces/bot-home'
import { adoptBotMoveChat } from './bot-move-chat-adopt'
import {
  botMoveChatPlacements,
  botMoveChatRootsHere,
  layKimiIndexLine
} from './bot-move-chat-placements'
import { releaseBotMoveConversations } from './bot-move-chat-release'
import { publishBotMoveChat, unpublishBotMoveChat } from './bot-move-chat-publish'
import { BotMoveChatsSchema, type BotMoveChats } from './bot-move-chats'
import { botMoveFolder } from './bot-move-folders'
import { resetBotMoveHome } from './bot-move-home'
import { botMoveInboxPackage, clearBotMoveInbox } from './bot-move-inbox'
import { BOT_MOVE_NOTE_FILE, botMoveNote } from './bot-move-note'
import { writeBotMoveNumbersNote } from './bot-move-numbers-note'
import { BotMovePackageError } from './bot-move-package'
import { readBotMovePackage } from './bot-move-package-read'
import {
  BotMoveHeldMailSchema,
  BotMoveItemRowsSchema,
  BotMoveRecordSchema,
  BotMoveRowsSchema
} from './bot-move-package-records'
import { BotMoveRefusal } from './bot-move-refusal'
import { botMoveNewRowIds } from './bot-move-row-ids'
import { saveBotMoveChanges } from './bot-move-save'
import { botMoveRowSchemas } from './bot-move-row-schemas'
import {
  layBotMoveRegistrations,
  readBotMoveRegistrations,
  readJson,
  undoBotMoveRegistrations
} from './bot-move-target-registrations'
import {
  writeBotMoveTargetState,
  type BotMoveTargetState,
  type BotMoveUnpacking
} from './bot-move-target-state'

type RecordChange = (change: Partial<BotMoveUnpacking>) => Promise<void>

/** Takes back what an unpack did; each step is safe to repeat. */
export async function undoBotMoveUnpack(
  runtime: OrcaRuntimeService,
  bot: Bot,
  done: BotMoveUnpacking
): Promise<void> {
  const { records, botItems, botWork } = runtime.parts.bots
  // Left as its Home, a chat opened here would keep the conversation the next unpack opens.
  await (done.homeChat
    ? records.setHome(bot.id, 'owner', { sessionId: done.homeChat, agent: bot.agent })
    : records.update(bot.id, (current) =>
        current.chatSessionId && done.chats.includes(current.chatSessionId)
          ? { forgetHome: true }
          : null
      ))
  if (done.itemUids.length > 0) {
    await botItems.store().dropMoveRows(done.itemUids)
  }
  if (done.workIds.length > 0) {
    await botWork.moveStore().dropMoveRows(done.workIds)
  }
  await undoBotMoveRegistrations(runtime, bot, done)
  for (const sessionId of done.chats) {
    await closeBotSession(runtime, sessionId, 'bot-move-undone').catch(() => undefined)
  }
  for (const written of done.written) {
    await unpublishBotMoveChat(written)
  }
  await resetBotMoveHome(
    records.list().find((entry) => entry.id === bot.id) ?? bot,
    botHomeFolder(bot)
  )
  await saveBotMoveChanges(runtime)
}

/** Folders a stopped unpack left hold the opened package: never kept. */
export async function forgetBotMoveStaging(moveId: string): Promise<void> {
  const folder = botMoveFolder(moveId)
  for (const name of await readdir(folder).catch(() => [])) {
    if (name.startsWith('unpack-')) {
      await rm(join(folder, name), { recursive: true, force: true })
    }
  }
}

/** The chats, each opened as the new bot's own; answers old session id → new. */
async function layChats(
  runtime: OrcaRuntimeService,
  carried: BotMoveChats,
  to: {
    bot: Bot
    home: string
    staging: string
    state: BotMoveTargetState
    done: BotMoveUnpacking
    record: RecordChange
  }
): Promise<{ ids: Record<string, string>; homeChat: string | null }> {
  const { bot, home, staging, state, done, record } = to
  const ids: Record<string, string> = {}
  let homeChat: string | null = null
  const roots = botMoveChatRootsHere()
  await releaseBotMoveConversations(runtime, bot, carried.chats)
  for (const chat of carried.chats) {
    const placements = await botMoveChatPlacements(runtime, chat, home, roots)
    if (!placements) {
      throw new BotMoveRefusal('A chat has no place to go on the new computer.')
    }
    for (const { source, destination } of placements) {
      const entry: BotMoveUnpacking['written'][number] = {
        agent: chat.agent,
        temp: `${destination}.orca-move-${state.moveId}`,
        destination
      }
      await record({ written: [...done.written, entry] })
      await publishBotMoveChat({
        source: join(staging, ...source.split('/')),
        written: entry,
        oldHome: carried.oldHome,
        newHome: home,
        owned: () => record({ written: [...done.written] })
      })
    }
    await layKimiIndexLine(chat, home, roots)
    const sessionId = randomUUID()
    await record({ chats: [...done.chats, sessionId] })
    await adoptBotMoveChat(runtime, bot, chat, {
      staging,
      sessionId,
      source: state.peer,
      home,
      moveId: state.moveId
    })
    ids[chat.sessionId] = sessionId
    if (chat.home) {
      homeChat = sessionId
    }
  }
  return { ids, homeChat }
}

async function openPackage(
  runtime: OrcaRuntimeService,
  state: BotMoveTargetState & { package: NonNullable<BotMoveTargetState['package']> },
  staging: string
): Promise<void> {
  try {
    await readBotMovePackage({
      packagePath: botMoveInboxPackage(state.moveId),
      sha256: state.package.sha256,
      key: state.package.key,
      destinationDirectory: staging,
      rowSchemas: await botMoveRowSchemas(runtime)
    })
  } catch (error) {
    // One that fails its check is sent again; a local failure (a full disk) keeps it.
    if (
      error instanceof BotMovePackageError &&
      error.code !== 'bot-move-package-destination-exists'
    ) {
      await clearBotMoveInbox(state.moveId)
    }
    throw error
  }
}

/** Answers the schedules the start may turn on, and what undoing the unpack would take back. */
export async function unpackBotMove(
  runtime: OrcaRuntimeService,
  bot: Bot,
  state: BotMoveTargetState & { package: NonNullable<BotMoveTargetState['package']> }
): Promise<{ turnOn: string[]; unpacking: BotMoveUnpacking }> {
  const { records, botItems, botWork } = runtime.parts.bots
  await forgetBotMoveStaging(state.moveId)
  const staging = join(botMoveFolder(state.moveId), `unpack-${randomUUID()}`)
  const home = botHomeFolder(bot)
  const done: BotMoveUnpacking = {
    homeChat: bot.chatSessionId,
    chats: [],
    written: [],
    itemUids: [],
    workIds: []
  }
  const record: RecordChange = async (change) => {
    Object.assign(done, change)
    await writeBotMoveTargetState({ ...state, unpacking: done })
  }
  try {
    await openPackage(runtime, state, staging)
    // Every record is read and checked before anything here changes.
    const moved = await readJson(join(staging, 'record', 'move.json'), BotMoveRecordSchema)
    const carried = await readJson(join(staging, 'record', 'chats.json'), BotMoveChatsSchema)
    const held = await readJson(join(staging, 'mail', 'held.json'), BotMoveHeldMailSchema)
    const work = await readJson(join(staging, 'rows', 'work.json'), BotMoveRowsSchema)
    const items = await readJson(join(staging, 'rows', 'items.json'), BotMoveItemRowsSchema)
    const registrations = await readBotMoveRegistrations(staging)
    await record({})
    await copyPath(join(staging, 'home'), home, { recursive: true, force: true }).catch(
      (error: unknown) => {
        if (!isFileMissing(error)) {
          throw error
        }
      }
    )
    const chats = await layChats(runtime, carried, { bot, home, staging, state, done, record })
    const ids = { ...chats.ids, [moved.botId]: bot.id }
    if (chats.homeChat) {
      await records.setHome(bot.id, 'owner', { sessionId: chats.homeChat, agent: bot.agent })
    }
    const latest = records.list().find((entry) => entry.id === bot.id) ?? bot
    await writeBotHome(localBotHomeFilesystem, home, latest)
    const picture = moved.avatarUpload
      ? await readFile(join(home, BOT_AVATAR_FILE)).catch(() => null)
      : null
    if (picture) {
      await records
        .setAvatarImage(bot.id, picture)
        .catch((error: unknown) => console.warn('[bots] a moved bot’s picture was refused', error))
    }
    // The rows' new ids are recorded before they are written, so they can be taken back exactly.
    const newIds = botMoveNewRowIds(items.items, work)
    await record({
      itemUids: items.items.map((item) => newIds[String(item.uid)]!),
      workIds: work.map((row) => newIds[String(row.id)]!)
    })
    const fallbackChatId = chats.homeChat ?? bot.chatSessionId ?? ''
    const rekey = { ids, fallbackChatId, newIds, ownerBotId: moved.botId }
    await botWork.moveStore().importMoveRows(work, rekey)
    const numbers = await botItems.store().importMoveRows(items, rekey)
    // In the home, so undoing the unpack takes it back with the rest.
    const numbersNote = await writeBotMoveNumbersNote(home, {
      source: state.peer,
      at: new Date(),
      numbers
    })
    const turnOn = await layBotMoveRegistrations(runtime, registrations, {
      bot,
      moveId: state.moveId,
      chatIds: ids,
      done,
      record
    })
    const { leftovers } = moved
    await writeFile(
      join(home, BOT_MOVE_NOTE_FILE),
      botMoveNote({ source: state.peer, home, numbers, numbersNote, leftovers, held })
    )
    return { turnOn, unpacking: done }
  } catch (error) {
    // Taken back now; if that fails too, the saved list is taken back before the next unpack.
    await undoBotMoveUnpack(runtime, bot, done)
      .then(() => writeBotMoveTargetState({ ...state, unpacking: undefined }))
      .catch((undo: unknown) => console.warn('[bots] a failed unpack wasn’t taken back yet:', undo))
    throw error
  } finally {
    await rm(staging, { recursive: true, force: true }).catch((error: unknown) =>
      console.warn('[bots] a move’s unpack folder stayed behind:', error)
    )
  }
}
