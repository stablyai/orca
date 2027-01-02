// Clear for inbox rows: an agent row through its pane's cleared-at cutoff, a bot item through its own mark or, for
// many items of one bot, one clear of every item through an event (a host keeps only so many marks per bot).
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { botRefKey } from '@/lib/bot-hosts'
import { markBotItemsCleared, readBotItemsCleared } from '@/lib/bot-items-seen'
import { botHostTakes } from '@/components/bots/hosts/bot-host-capability'
import { BOTS_ITEM_CLEAR_CURSOR_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { BotItemActivityMark } from '#shared/bots/items/bot-item-activity-marks'
import { planClearCompletedActivity } from '../thread-list/activity-clear-completed'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { isActivityInboxEntryClearable } from './activity-inbox-entry-state'
import {
  botItemClearCursor,
  botItemMarkKey,
  clearBotItemMarkPatch,
  isBotItemCleared,
  readBotItemMark
} from './activity-inbox-bot-item-marks'
import {
  currentBotItems,
  type BotItemsByBot,
  type ItemEntry
} from './activity-inbox-bot-item-reads'

/**
 * The picked items of each bot whose host keeps a clear of every item, from a current list, that one clear covers
 * (`botItemClearCursor`), sent and shown at once; a covered item with a manual unread still takes its own mark.
 */
function clearBotItemsThrough(
  items: readonly ItemEntry[],
  itemsByBot: BotItemsByBot,
  marks: Readonly<Record<string, BotItemActivityMark>>
): Set<string> {
  const byBot = new Map<string, ItemEntry[]>()
  for (const entry of items) {
    const key = botRefKey(entry.bot)
    const group = byBot.get(key)
    if (group) {
      group.push(entry)
    } else {
      byBot.set(key, [entry])
    }
  }
  const covered = new Set<string>()
  for (const picked of byBot.values()) {
    const { bot } = picked[0]
    const state = currentBotItems(itemsByBot, bot)
    if (
      !state ||
      bot.itemActivityMarks === undefined ||
      !botHostTakes(bot, BOTS_ITEM_CLEAR_CURSOR_RUNTIME_CAPABILITY)
    ) {
      continue
    }
    const known = readBotItemsCleared(bot)
    const through = botItemClearCursor(
      new Set(picked.map((entry) => entry.item.uid)),
      state.open,
      (item) => isBotItemCleared(readBotItemMark(marks, bot, item), item, known)
    )
    if (through <= known) {
      continue
    }
    markBotItemsCleared(bot, through)
    for (const entry of picked) {
      const mark = readBotItemMark(marks, bot, entry.item)
      if (mark?.unread === undefined && isBotItemCleared(undefined, entry.item, through)) {
        covered.add(entry.key)
      }
    }
  }
  return covered
}

/** Clears the clearable rows among `entries`; returns how many it cleared. */
export function clearActivityInboxEntries(
  entries: readonly ActivityInboxEntry[],
  itemsByBot: BotItemsByBot
): number {
  const state = useAppStore.getState()
  const clearable = entries.filter(isActivityInboxEntryClearable)
  const threads = clearable.flatMap((entry) => (entry.kind === 'agent' ? [entry.thread] : []))
  // Entries were already judged clearable: a quiet ask is clearable here though "Clear completed" skips it.
  const plan = planClearCompletedActivity(threads, state, Date.now(), () => true)
  const items = clearable.filter((entry): entry is ItemEntry => entry.kind === 'item')
  const questionIds = clearable.flatMap((entry) =>
    entry.kind === 'question' ? [entry.question.id] : []
  )
  const count = plan.clearedThreadCount + items.length + questionIds.length
  if (count === 0) {
    return 0
  }
  if (questionIds.length > 0) {
    // The question stays listed when the host refuses, so the user can retry.
    void callRuntimeRpc({ kind: 'local' }, 'agentQuestions.clear', { ids: questionIds }).catch(
      (error: unknown) => {
        console.error(error)
        toast.error(translate('activityInbox.questionClearFailed', 'Could not clear the question'))
      }
    )
  }
  const covered = clearBotItemsThrough(items, itemsByBot, state.botItemActivityMarks)
  const itemPatch: Record<string, BotItemActivityMark> = {}
  for (const entry of items) {
    const key = botItemMarkKey(entry.bot, entry.item)
    if (!covered.has(entry.key)) {
      itemPatch[key] = clearBotItemMarkPatch(state.botItemActivityMarks[key], entry.item)
    }
  }
  state.applyActivityClearedAt(plan.cutoffPatch)
  state.applyBotItemActivityMarks(itemPatch)
  return count
}
