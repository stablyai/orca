// What you can do to one inbox row. To-dos (an agent blocked on you, an access request, an old host's bot item)
// are answered, not read or cleared; a row kept only because you opened it (`gone`) has nothing left to mark.
import type { ActivityInboxEntry } from './activity-inbox-entries'

/** Read/unread, clear and select apply: news, not a to-do. */
export function isActivityInboxEntryNews(entry: ActivityInboxEntry): boolean {
  return entry.kind !== 'access' && !entry.todo && !entry.gone
}

/** Access requests and agent questions are never marked read: they stay until answered or cleared. */
export function hasActivityInboxReadState(
  entry: ActivityInboxEntry
): entry is Exclude<ActivityInboxEntry, { kind: 'access' | 'question' }> {
  return entry.kind !== 'access' && entry.kind !== 'question'
}

export function isActivityInboxEntryUnread(entry: ActivityInboxEntry): boolean {
  return entry.kind !== 'access' && !entry.read
}

/** To-dos have no read control and stay until resolved. */
export function needsActivityInboxAttention(entry: ActivityInboxEntry): boolean {
  return entry.kind === 'access' || entry.todo === true || !entry.read
}

/** A live agent turn (a failed main agent with subagents still running) keeps its row until it settles. */
export function isActivityInboxEntryClearable(entry: ActivityInboxEntry): boolean {
  if (!isActivityInboxEntryNews(entry)) {
    return false
  }
  return entry.kind !== 'agent' || entry.thread.currentAgentState === null
}
