import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/chat-pane-address'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { activityInboxKind } from './activity-inbox'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import type { Bot } from '../../../../../shared/bot-types'

/**
 * The last opened row stays until another opens, even once it stops being listed (its agent went back to work,
 * its bot went offline); the caller drops an item known to have left Needs you once its reply closes.
 * Agent rows follow their pane and bot ownership; missing panes/items are marked gone.
 * Closed chats and decided access requests leave the list.
 */
export function withOpenedEntry(
  entries: ActivityInboxEntry[],
  opened: ActivityInboxEntry | null,
  threads: readonly AgentPaneThread[],
  botOfThread?: (thread: AgentPaneThread) => Bot | null,
  itemLeft = false
): ActivityInboxEntry[] {
  if (!opened || entries.some((entry) => entry.key === opened.key)) {
    return entries
  }
  if (opened.kind === 'access' || opened.kind === 'message') {
    return entries
  }
  if (opened.kind !== 'agent') {
    // On the kept row alone, so a refresh of its bot's list re-renders no other row.
    const kept = { ...opened, gone: true as const, left: itemLeft }
    return [...entries, kept]
  }
  const thread = threads.find((candidate) => candidate.paneKey === opened.thread.paneKey)
  if (!thread) {
    if (chatPaneKeySessionId(opened.thread.paneKey) !== null) {
      return entries
    }
    return [...entries, { ...opened, gone: true }]
  }
  // Listed again only once it no longer waits on you, so it is no to-do now.
  const { todo: _wasToDo, waitsForYou: _waitedForYou, ...rest } = opened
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

/** Whether a kept item is known to have left Needs you; undefined for any other row. */
export const keptItemLeft = (entry: ActivityInboxEntry): boolean | undefined =>
  'left' in entry ? entry.left === true : undefined
