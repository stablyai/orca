// Clear for inbox rows: an agent row through its pane's cleared-at cutoff, a bot item through its own mark.
import { useAppStore } from '@/store'
import { applyBotItemMarkEdits } from '@/lib/bot-item-marks-for-bot'
import type { BotItemActivityMark } from '../../../../../shared/bots/bot-item-activity-marks'
import { planClearCompletedActivity } from '../thread-list/activity-clear-completed'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { isActivityInboxEntryClearable } from './activity-inbox-entry-state'
import {
  botItemMarkKey,
  clearBotItemMarkPatch,
  readBotItemMark
} from './activity-inbox-bot-item-marks'

/** Clears the clearable rows among `entries`; returns how many it cleared. */
export function clearActivityInboxEntries(entries: readonly ActivityInboxEntry[]): number {
  const state = useAppStore.getState()
  const clearable = entries.filter(isActivityInboxEntryClearable)
  const threads = clearable.flatMap((entry) => (entry.kind === 'agent' ? [entry.thread] : []))
  // Entries were already judged clearable: a quiet ask is clearable here though "Clear completed" skips it.
  const plan = planClearCompletedActivity(threads, state, Date.now(), () => true)
  const itemPatch: Record<string, BotItemActivityMark> = {}
  for (const entry of clearable) {
    if (entry.kind !== 'item') {
      continue
    }
    const key = botItemMarkKey(entry.bot, entry.item)
    itemPatch[key] = clearBotItemMarkPatch(
      readBotItemMark(state.botItemActivityMarks, entry.bot, entry.item),
      entry.item
    )
  }
  const count = plan.clearedThreadCount + Object.keys(itemPatch).length
  if (count === 0) {
    return 0
  }
  state.applyActivityClearedAt(plan.cutoffPatch)
  applyBotItemMarkEdits(itemPatch)
  return count
}
