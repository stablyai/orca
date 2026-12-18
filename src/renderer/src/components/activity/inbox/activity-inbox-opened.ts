import type { AgentPaneThread } from '../threads/activity-thread-types'
import { activityInboxKind } from './activity-inbox'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import type { Bot } from '../../../../../shared/bot-types'

/**
 * The last opened row stays until another opens, even once it stops being listed (its agent went back to work,
 * its item was answered). Agent rows follow their pane and bot ownership; missing panes/items are marked gone.
 * Access requests must stay live.
 */
export function withOpenedEntry(
  entries: ActivityInboxEntry[],
  opened: ActivityInboxEntry | null,
  threads: readonly AgentPaneThread[],
  botOfThread?: (thread: AgentPaneThread) => Bot | null
): ActivityInboxEntry[] {
  if (!opened || entries.some((entry) => entry.key === opened.key)) {
    return entries
  }
  if (opened.kind === 'access') {
    return entries
  }
  if (opened.kind !== 'agent') {
    return [...entries, { ...opened, gone: true }]
  }
  const thread = threads.find((candidate) => candidate.paneKey === opened.thread.paneKey)
  if (!thread) {
    // A closed running chat left nothing to read, and would still say Working.
    if (opened.running) {
      return entries
    }
    return [...entries, { ...opened, gone: true }]
  }
  // Listed again only once it no longer waits on you, so it is no to-do now.
  const { todo: _wasToDo, running: _wasRunning, liveOnly: wasLiveOnly, ...rest } = opened
  return [
    ...entries,
    {
      ...rest,
      openedOnly: true,
      thread,
      bot: botOfThread ? botOfThread(thread) : opened.bot,
      at: thread.latestTimestamp,
      ask: activityInboxKind(thread) === 'ask',
      read: !thread.unread,
      // Still nothing to read or clear, even after Show all chats turns off in another window.
      ...(wasLiveOnly && thread.events.length === 0 ? { liveOnly: true as const } : {})
    }
  ]
}
