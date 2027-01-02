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
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { BotFolderRefused } from './bot-move-folder'
import { MovedSettings, settingsHere } from './bot-moved-settings'
import { MovedWork, movingWork, takesWork, workHere, type WorkStores } from './bot-moved-work'

const Records = lazyZodSchema(() =>
  z.strictObject({
    /** Its record without what stays (bot-moved-settings.ts). */
    settings: MovedSettings,
    work: MovedWork,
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
type Stores = WorkStores & { botItems: Items }

export const movedRecordStores = ({ parts }: Pick<OrcaRuntimeService, 'parts'>): Stores => ({
  botItems: parts.bots.botItems,
  store: parts.host.requireStore(),
  actsFor: parts.orchestration.getOrchestrationDb().botConversationActsFor
})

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
  stores: Stores,
  bot: Bot,
  home: string,
  sessionIds: readonly string[],
  root: string
): Promise<Records> {
  const { botItems } = stores
  const botId = bot.id
  const chats = Object.fromEntries(sessionIds.map((id) => [id, botItems.chatRootOf(id)]))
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
    work: movingWork(stores, bot, chats),
    items: store ? await store.readMovingItems(botId, [home, await realpath(home)]) : null,
    chats,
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
export async function checkMovedRecords(
  stores: Stores,
  botId: string,
  path: string
): Promise<void> {
  const { items, work, chats } = await readRecords(path)
  if (!takesWork(stores, botId, work, chats)) {
    throw new BotFolderRefused('invalid', 'automations')
  }
  if (items && !(await stores.botItems.store(false).takesMovedItems(items))) {
    throw new BotFolderRefused('needs-update', 'items')
  }
}

/** Safe to repeat. `moved`: each chat's id here by its old one; `workspace`: the bot's home here. `keep`
 *  writes what goes with the bot's own record. */
export async function writeMovedRecords(
  stores: Stores,
  move: BotMoveIdentity,
  path: string,
  moved: Readonly<Record<string, string>>,
  workspace: string,
  root: string
): Promise<{ settings: Partial<Bot>; keep: () => () => void }> {
  const { settings, work, items, chats, host, uploads } = await readRecords(path)
  const ids = Object.entries(chats).flatMap(([id, root]) => {
    const here = Object.hasOwn(moved, id) ? moved[id] : undefined
    return here ? [id, root].map((old): [string, string] => [old, here]) : []
  })
  const keep = workHere(stores, work, ids, workspace)
  if (!items) {
    return { settings: settingsHere(settings, moved, 0), keep }
  }
  ids.push([host, await hostHere()])
  const { botItems } = stores
  const store = botItems.store(false)
  const files = { from: uploads, to: storeHere(root) }
  botItems.numbers.saw(await store.writeMovedItems(move, items, Object.fromEntries(ids), files))
  const { events } = (await store.movedItemIds(move.moveId))!
  return { settings: settingsHere(settings, moved, events), keep }
}

export async function openMovedCards(botItems: Items, botId: string): Promise<void> {
  const store = await botItems.existingStore(false)
  if (store) {
    await store.openMovedCards(botId, await hostHere())
    botItems.eachCardDrain((drain) => drain.nudge())
  }
}
