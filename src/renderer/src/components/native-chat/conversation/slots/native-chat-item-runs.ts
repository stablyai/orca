// The stretches of a bot's chat that are about the same items, in the order they were said.
import type { NativeChatBotTurnItem } from '#shared/native-chat/transcript/bot-chat/native-chat-bot-turn-items'
import { nativeChatSlotDrawsForBot, sameNativeChatBotItems } from './native-chat-bot-item-cards'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'

export type NativeChatItemRun = {
  key: string
  /** Empty for a stretch about no item. */
  items: readonly NativeChatBotTurnItem[]
  /** Slot indexes, both included. */
  first: number
  last: number
  /** The first row drawn in the run's card, null about no item; where going to the run lands. */
  card: { messageId: string; slotIndex: number } | null
}

const NO_ITEMS: readonly NativeChatBotTurnItem[] = []

export function nativeChatItemRuns(
  slots: readonly NativeChatTranscriptSlot[]
): readonly NativeChatItemRun[] {
  const itemsByTurn = new Map<string, readonly NativeChatBotTurnItem[]>()
  for (const slot of slots) {
    if (slot.kind !== 'message' || slot.turnKey === undefined) {
      continue
    }
    if (slot.itemCard) {
      itemsByTurn.set(slot.turnKey, slot.itemCard.items)
    } else if (nativeChatSlotDrawsForBot(slot) && !itemsByTurn.has(slot.turnKey)) {
      itemsByTurn.set(slot.turnKey, NO_ITEMS)
    }
  }
  const runs: NativeChatItemRun[] = []
  for (const [index, slot] of slots.entries()) {
    const run = runs.at(-1)
    // A turn the bot has said nothing in yet stays with what came before it.
    const items = itemsByTurn.get(slot.turnKey ?? '') ?? run?.items
    const card =
      slot.kind === 'message' && slot.itemCard?.items.length
        ? { messageId: slot.message.id, slotIndex: index }
        : null
    if (run && items && sameNativeChatBotItems(run.items, items)) {
      run.last = index
      run.card ??= card
      continue
    }
    runs.push({
      key: `${slot.turnKey ?? ''}:${items?.map(({ uid }) => uid).join() ?? ''}`,
      items: items ?? NO_ITEMS,
      first: index,
      last: index,
      card
    })
  }
  return runs
}

/** The nearest run before or after `from` about other items than it, past those about closed items
 *  alone. Beyond one of those, the same items again are another place. */
export function nextNativeChatItemRun(
  runs: readonly NativeChatItemRun[],
  from: NativeChatItemRun,
  step: 1 | -1,
  isOpen: (item: NativeChatBotTurnItem) => boolean
): NativeChatItemRun | null {
  let passed = false
  for (let at = runs.indexOf(from) + step; at >= 0 && at < runs.length; at += step) {
    const run = runs[at]
    if (!run?.card) {
      continue
    }
    if (!run.items.some(isOpen)) {
      passed = true
    } else if (passed || !sameNativeChatBotItems(run.items, from.items)) {
      return run
    }
  }
  return null
}

/** Where in the transcript the reader is taken to be reading: a third of the way down the view,
 *  sliding to its top at the start and to its bottom at the end, so the first and last runs count. */
export function nativeChatReadingLine({
  scrollTop,
  clientHeight,
  scrollHeight
}: Pick<HTMLElement, 'scrollTop' | 'clientHeight' | 'scrollHeight'>): number {
  const third = clientHeight / 3
  const below = Math.max(0, scrollHeight - clientHeight - scrollTop)
  const fromEnd = Math.max(0, 1 - below / (clientHeight - third))
  const resting = Math.min(third, scrollTop)
  return scrollTop + resting + (clientHeight - resting) * fromEnd
}

export type NativeChatItemMention = {
  item: NativeChatBotTurnItem
  /** The latest run about it. */
  run: NativeChatItemRun
  runCount: number
}

/** Every item the chat is about, in the order it last came up: the newest is last, as in the chat. */
export function nativeChatItemMentions(
  runs: readonly NativeChatItemRun[]
): readonly NativeChatItemMention[] {
  const mentions = new Map<string, NativeChatItemMention>()
  for (const run of runs) {
    for (const item of run.items) {
      const runCount = (mentions.get(item.uid)?.runCount ?? 0) + 1
      mentions.delete(item.uid)
      mentions.set(item.uid, { item, run, runCount })
    }
  }
  return [...mentions.values()]
}
