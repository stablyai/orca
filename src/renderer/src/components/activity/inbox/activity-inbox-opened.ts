import type { AgentPaneThread } from '../threads/activity-thread-types'
import { activityInboxKind } from './activity-inbox'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import type { Bot } from '../../../../../shared/bot-types'

/** The row you last opened, and whether focus has reached its agent pane since. */
export type OpenedInboxRow = { entry: ActivityInboxEntry; focusLanded: boolean }

/**
 * An opened agent row is kept, though read, only while you are on it: once focus has reached its pane and then
 * moved anywhere else, it is let go. Until focus first lands (the open is still activating, or its pane is
 * closed) it stays, as bot items and access requests always do until another row opens. Returns `opened`
 * itself when nothing changed, so a caller can tell a no-op apart.
 */
export function followOpenedRowFocus(
  opened: OpenedInboxRow | null,
  focusedPaneKey: string | null
): OpenedInboxRow | null {
  if (!opened || opened.entry.kind !== 'agent') {
    return opened
  }
  if (focusedPaneKey === opened.entry.thread.paneKey) {
    return opened.focusLanded ? opened : { ...opened, focusLanded: true }
  }
  return opened.focusLanded ? null : opened
}

/**
 * The last opened agent or item stays listed, read or not, until another opens (an agent row: until you also
 * leave its pane). Agent rows follow their pane and bot ownership; missing panes/items are marked gone. Access
 * requests must stay live.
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
    return [...entries, { ...opened, gone: true }]
  }
  // Listed again only once it no longer waits on you, so it is no to-do now.
  const { todo: _wasToDo, ...rest } = opened
  return [
    ...entries,
    {
      ...rest,
      thread,
      bot: botOfThread ? botOfThread(thread) : opened.bot,
      at: thread.latestTimestamp,
      ask: activityInboxKind(thread) === 'ask'
    }
  ]
}
