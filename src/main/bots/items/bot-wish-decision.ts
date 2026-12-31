// A press on a wish: Orca saves the change and closes the item.
// One at a time per bot, and the file is written only while it still is what the change was made on.
import { join } from 'node:path'
import { botMemoryChange } from '#shared/bot-memory-lines'
import type { Bot } from '#shared/bot-types'
import type { BotItemWishText } from '#shared/bots/items/bot-item-wish'
import { isOpenBotItemStatus } from '#shared/bots/items/bot-items'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import type { RuntimeBotsPart } from '../../runtime/agent-session/runtime-bots-part'
import type { BotMemoryRecord } from '../soul-memory/bot-memory-record'
import { botWishChange } from '../soul-memory/bot-wish-change'
import { botHomeFolder, localBotHomeFilesystem } from '../workspaces/bot-home'
import { BotItemError } from './bot-item-error'
import { botWishClosedWords } from './bot-item-wishes'
import type { BotItemOwnerActor } from './bot-items-input'
import type { BotItemRecord, BotItemWish } from './bot-items-schema'

type WishRuntime = { parts: { bots: Pick<RuntimeBotsPart, 'records' | 'botItems'> } }

export type BotWishPress = {
  yes: boolean
  /** The item's version the person saw. */
  version: number
  actor: BotItemOwnerActor
  /** Asked again when the press's turn comes: a role can end while it waits. */
  mayDecide: () => boolean
}

const deciding = new Map<string, Promise<void>>()

const wishFile = (bot: Bot, { file }: BotItemWish): string =>
  join(botHomeFolder(bot), file === 'soul' ? 'SOUL.md' : 'MEMORY.md')

const lineChanged = (): BotItemError =>
  new BotItemError('item_changed', 'This line has changed since then, so nothing was saved.')

/** The change on today's text; the wish's own lines alone while they don't fit it. */
function wishText(wish: BotItemWish, today: string | null): BotItemWishText {
  const change = today === null ? null : botWishChange(today, wish)
  if (today !== null && change?.kind === 'change') {
    return { before: today, after: change.text }
  }
  const joined = (side: 'old' | 'next') => wish.edits.flatMap((edit) => edit[side] || []).join('\n')
  return { before: joined('old'), after: joined('next') }
}

async function saveSoul(path: string, before: string, after: string): Promise<void> {
  if (!(await localBotHomeFilesystem.replaceText(path, before, after))) {
    throw new BotItemError(
      'item_changed',
      'The text just changed, so nothing was saved. Try again.'
    )
  }
}

const saveMemory = (memory: Pick<BotMemoryRecord, 'change'>, bot: Bot, wish: BotItemWish) =>
  memory.change(bot.id, botHomeFolder(bot), { kind: 'owner' }, (before) => {
    const change = botWishChange(before, wish)
    if (change.kind !== 'change') {
      throw lineChanged()
    }
    return { ...botMemoryChange(before, change.text), text: change.text }
  })

async function decide(runtime: WishRuntime, uid: string, press: BotWishPress): Promise<void> {
  const { botItems, records } = runtime.parts.bots
  const store = botItems.store()
  const item = await store.getWithWishes(uid)
  const bot = records.list().find((entry) => entry.id === item?.ownerBotId)
  if (!item?.wish || !bot || !press.mayDecide()) {
    throw new BotItemError('not_found', 'Only the bot’s owner or a team admin decides this.')
  }
  const { wish } = item
  if (!isOpenBotItemStatus(item.status)) {
    throw new BotItemError('item_closed', botWishClosedWords(wish))
  }
  if (press.version !== item.version) {
    throw new BotItemError('item_changed', 'This changed since you looked. Read it, then decide.')
  }
  const path = wishFile(bot, wish)
  const today = await localBotHomeFilesystem.readText(path)
  const change = today === null ? null : botWishChange(today, wish)
  if (press.yes) {
    if (today === null || !change) {
      throw new Error(`Could not read your bot's ${wish.file}; try again.`)
    }
    if (change.kind === 'conflict') {
      throw lineChanged()
    }
    if (change.kind === 'change') {
      await (wish.file === 'soul'
        ? saveSoul(path, today, change.text)
        : saveMemory(records.memory, bot, wish))
    }
  }
  // Already as asked, by an earlier press Orca stopped after, say: then neither answer changes it.
  const settled = change?.kind === 'saved' || change?.kind === 'gone' ? change.kind : null
  const how = settled ?? (press.yes ? 'yes' : 'no')
  await store.endWish(uid, wish, how, wishText(wish, today), press.actor)
  botItems.changed([item])
  // The change is saved and the answer owed: neither waits on the chat taking it.
  void botItems
    .sendOwedMail()
    .catch((error: unknown) => console.warn('[bots] a wish’s answer was not sent', error))
}

export function decideBotWish(
  runtime: WishRuntime,
  item: Pick<BotItemRecord, 'uid' | 'ownerBotId'>,
  press: BotWishPress
): Promise<void> {
  return runKeyedSerializedOperation(deciding, item.ownerBotId, () =>
    decide(runtime, item.uid, press)
  )
}

/** The change as whoever decides sees it: on today's text while it waits, as it was decided after. */
export async function readBotWishText(
  runtime: WishRuntime,
  item: BotItemRecord & { wish: BotItemWish }
): Promise<BotItemWishText> {
  const { botItems, records } = runtime.parts.bots
  if (!isOpenBotItemStatus(item.status)) {
    return (await botItems.store().wishText(item.uid)) ?? wishText(item.wish, null)
  }
  const bot = records.list().find((entry) => entry.id === item.ownerBotId)
  return wishText(
    item.wish,
    bot ? await localBotHomeFilesystem.readText(wishFile(bot, item.wish)) : null
  )
}
