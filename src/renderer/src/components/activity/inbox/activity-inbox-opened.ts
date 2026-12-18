import type { AgentPaneThread } from '../threads/activity-thread-types'
import { activityInboxKind } from './activity-inbox'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import type { Bot } from '../../../../../shared/bot-types'

// Keep the last opened agent visible. A missing item only stays to anchor its open popover.
export function withOpenedEntry(
  entries: ActivityInboxEntry[],
  opened: ActivityInboxEntry | null,
  threads: readonly AgentPaneThread[],
  botOfThread?: (thread: AgentPaneThread) => Bot | null,
  popoverItemKey: string | null = null
): ActivityInboxEntry[] {
  if (!opened || entries.some((entry) => entry.key === opened.key)) {
    return entries
  }
  if (opened.kind === 'access' || (opened.kind === 'item' && opened.key !== popoverItemKey)) {
    return entries
  }
  if (opened.kind !== 'agent') {
    return [...entries, { ...opened, gone: true }]
  }
  const thread = threads.find((candidate) => candidate.paneKey === opened.thread.paneKey)
  if (!thread) {
    return [...entries, { ...opened, gone: true }]
  }
  // Listed again only once it no longer waits on you, so it is no to-do now.
  const { todo: _wasToDo, ...rest } = opened
  return [
    ...entries,
    {
      ...rest,
      openedOnly: true,
      thread,
      bot: botOfThread ? botOfThread(thread) : opened.bot,
      at: thread.latestTimestamp,
      ask: activityInboxKind(thread) === 'ask',
      read: !thread.unread
    }
  ]
}
