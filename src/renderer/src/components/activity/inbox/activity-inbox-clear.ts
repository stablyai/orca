// Clear for inbox rows: an agent row through its pane's cleared-at cutoff, a bot item through its own mark. One
// toast offers Undo for the whole action; undo restores only what nothing has moved since.
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import type { BotItemActivityMark } from '../../../../../shared/bots/bot-item-activity-marks'
import { planClearCompletedActivity } from '../thread-list/activity-clear-completed'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { isActivityInboxEntryClearable } from './activity-inbox-entry-state'
import { botItemMarkKey, clearBotItemMarkPatch } from './activity-inbox-bot-item-marks'

/** Clears the clearable rows among `entries`; returns how many it cleared. */
export function clearActivityInboxEntries(entries: readonly ActivityInboxEntry[]): number {
  const state = useAppStore.getState()
  const clearable = entries.filter(isActivityInboxEntryClearable)
  const threads = clearable.flatMap((entry) => (entry.kind === 'agent' ? [entry.thread] : []))
  // Entries were already judged clearable: a quiet ask is clearable here though "Clear completed" skips it.
  const plan = planClearCompletedActivity(threads, state, Date.now(), () => true)
  const itemPatch: Record<string, BotItemActivityMark> = {}
  const itemRestore: Record<string, BotItemActivityMark | null> = {}
  for (const entry of clearable) {
    if (entry.kind !== 'item') {
      continue
    }
    const key = botItemMarkKey(entry.bot, entry.item)
    const previous = state.botItemActivityMarks[key]
    itemPatch[key] = clearBotItemMarkPatch(previous, entry.item)
    itemRestore[key] = previous ?? null
  }
  const count = plan.clearedThreadCount + Object.keys(itemPatch).length
  if (count === 0) {
    return 0
  }
  state.applyActivityClearedAt(plan.cutoffPatch)
  state.applyBotItemActivityMarks(itemPatch)
  toast(
    translate('activityInbox.clearedRows', 'Cleared {{count}} rows', {
      count,
      defaultValue_one: 'Cleared {{count}} row'
    }),
    {
      action: {
        label: translate('activityInbox.undo', 'Undo'),
        onClick: () => {
          const current = useAppStore.getState()
          const cutoffRestore: Record<string, number | null> = {}
          for (const paneKey of Object.keys(plan.restorePatch)) {
            if (current.activityClearedAtByPaneKey[paneKey] === plan.cutoffPatch[paneKey]) {
              cutoffRestore[paneKey] = plan.restorePatch[paneKey] ?? null
            }
          }
          const markRestore: Record<string, BotItemActivityMark | null> = {}
          for (const [key, mark] of Object.entries(itemPatch)) {
            if (current.botItemActivityMarks[key] === mark) {
              markRestore[key] = itemRestore[key]
            }
          }
          current.applyActivityClearedAt(cutoffRestore)
          current.applyBotItemActivityMarks(markRestore)
        }
      }
    }
  )
  return count
}
