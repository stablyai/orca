import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/chat-pane-address'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { activityInboxKind } from './activity-inbox'
import { isRunningActivityState } from '../events/activity-event-state'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import type { Bot } from '../../../../../shared/bot-types'

/**
 * The last opened row stays until another opens, even once it stops being listed (its agent went back to work,
 * its item was answered). Agent rows follow their pane and bot ownership; missing panes/items are marked gone.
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
  if (opened.kind === 'access') {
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
    // A closed running pane left nothing to read, and would still say Working.
    if (opened.running) {
      return entries
    }
    return [...entries, { ...opened, gone: true }]
  }
  // Listed again only once it no longer waits on you, so it is no to-do now.
  const { todo: _wasToDo, running: wasRunning, liveOnly: wasLiveOnly, ...rest } = opened
  const kind = activityInboxKind(thread)
  // Still running after Show all chats turns off in another window: a progress row, with nothing to read yet.
  const stillRunning =
    wasRunning === true && kind === null && isRunningActivityState(thread.currentAgentState)
  return [
    ...entries,
    {
      ...rest,
      openedOnly: true,
      thread,
      bot: botOfThread ? botOfThread(thread) : opened.bot,
      at: thread.latestTimestamp,
      ask: kind === 'ask',
      read: stillRunning || !thread.unread,
      ...(stillRunning ? { running: true as const } : {}),
      // Still nothing to read or clear, even after Show all chats turns off in another window.
      ...(wasLiveOnly && thread.events.length === 0 ? { liveOnly: true as const } : {})
    }
  ]
}

/** Whether a kept item is known to have left Needs you. */
export const keptItemLeft = (entry: ActivityInboxEntry): boolean =>
  'left' in entry && entry.left === true
