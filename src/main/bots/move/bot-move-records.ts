// What a moving bot has in Orca's own files, sent in one file with its home.
import { readdir, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { nothingLost } from '#shared/validation/nothing-lost'
import { resolveBotItemRuntimeHostId } from '../items/bot-item-answer-format'
import { isAgentSessionAttachmentPartFile } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { MovedItems } from '../items/bot-moved-items'
import type { BotMoveIdentity } from '#shared/bots/move/bot-move'
import type { RuntimeBotsPart } from '../../runtime/agent-session/runtime-bots-part'
import type { Bot } from '#shared/bot-types'
import { BotFolderRefused } from './bot-move-folder'
import { MovedSettings, settingsHere } from './bot-moved-settings'

const Records = lazyZodSchema(() =>
  z.strictObject({
    /** Its record without what stays (bot-moved-settings.ts). */
    settings: MovedSettings,
    /** Null without an items file. */
    items: MovedItems.nullable(),
    /** The chats that come along, and the id the bot's items name each by. */
    chats: z.record(z.string(), z.string()),
    /** The old computer, as its items name it. */
    host: z.string(),
    /** The files its items' comments name, by upload. Its chats bring them. */
    uploads: z.strictObject({
      root: z.string(),
      windows: z.boolean(),
      names: z.record(z.string(), z.array(z.string()))
    })
  })
)
type Records = z.infer<typeof Records>
type Items = Pick<
  RuntimeBotsPart['botItems'],
  'existingStore' | 'store' | 'chatRootOf' | 'numbers' | 'eachCardDrain'
>

/** Never without it: a card that says another computer's is answered and drawn by none. */
async function hostHere(): Promise<string> {
  const id = await resolveBotItemRuntimeHostId()
  if (!id) {
    throw new Error('bot_move_no_host')
  }
  return id
}

const storeHere = (root: string) => ({ root, windows: process.platform === 'win32' })

export async function readMovingRecords(
  botItems: Items,
  bot: Bot,
  home: string,
  sessionIds: readonly string[],
  root: string
): Promise<Records> {
  const botId = bot.id
  const store = await botItems.existingStore(false)
  const names: Record<string, string[]> = {}
  for (const id of (await store?.botCommentUploads(botId, root)) ?? []) {
    // One that is gone is named, and nowhere.
    const files = await readdir(join(root, id)).catch(() => [])
    // The longest first, as one name may begin like another.
    names[id] = files
      .filter((name) => !isAgentSessionAttachmentPartFile(name))
      .toSorted((a, b) => b.length - a.length)
  }
  return Records.parse({
    settings: bot,
    items: store ? await store.readMovingItems(botId, [home, await realpath(home)]) : null,
    chats: Object.fromEntries(sessionIds.map((id) => [id, botItems.chatRootOf(id)])),
    host: await hostHere(),
    uploads: { ...storeHere(root), names }
  })
}

async function readRecords(path: string): Promise<Records> {
  const sent: unknown = JSON.parse(await readFile(path, 'utf8'))
  const read = Records.safeParse(sent)
  if (!read.success || !nothingLost(sent, read.data)) {
    // A newer Orca wrote it.
    throw new BotFolderRefused('needs-update', 'records')
  }
  return read.data
}

/** Refuses what could not be written once the move is decided. */
export async function checkMovedRecords(botItems: Items, path: string): Promise<void> {
  const { items } = await readRecords(path)
  if (items && !(await botItems.store(false).takesMovedItems(items))) {
    throw new BotFolderRefused('needs-update', 'items')
  }
}

/** Safe to repeat. `moved`: each chat's id here by its old one. Returns the bot's settings here. */
export async function writeMovedRecords(
  botItems: Items,
  move: BotMoveIdentity,
  path: string,
  moved: Readonly<Record<string, string>>,
  root: string
): Promise<Partial<Bot>> {
  const { settings, items, chats, host, uploads } = await readRecords(path)
  if (!items) {
    return settingsHere(settings, moved, 0)
  }
  const ids = Object.entries(chats).flatMap(([id, root]) =>
    Object.hasOwn(moved, id) ? [id, root].map((old) => [old, moved[id]]) : []
  )
  ids.push([host, await hostHere()])
  const store = botItems.store(false)
  const files = { from: uploads, to: storeHere(root) }
  botItems.numbers.saw(await store.writeMovedItems(move, items, Object.fromEntries(ids), files))
  const { events } = (await store.movedItemIds(move.moveId))!
  return settingsHere(settings, moved, events)
}

export async function openMovedCards(botItems: Items, botId: string): Promise<void> {
  const store = await botItems.existingStore(false)
  if (store) {
    await store.openMovedCards(botId, await hostHere())
    botItems.eachCardDrain((drain) => drain.nudge())
  }
}
