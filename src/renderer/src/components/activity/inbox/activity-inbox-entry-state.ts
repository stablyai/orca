// What you can do to one inbox row. To-dos (an agent blocked on you, an access request, an old host's bot item)
// are answered, not read or cleared; a row kept only because you opened it (`gone`) has nothing left to mark.
import type { ActivityInboxEntry } from './activity-inbox-entries'

type ReadableEntry = Exclude<ActivityInboxEntry, { kind: 'access' | 'message' }>

/** Access requests are answered and agent messages cleared: neither is read or unread. */
export function hasReadState(entry: ActivityInboxEntry): entry is ReadableEntry {
  return entry.kind !== 'access' && entry.kind !== 'message'
}

/** Read/unread, clear and select apply: news, not a to-do. */
export function isActivityInboxEntryNews(entry: ActivityInboxEntry): boolean {
  return hasReadState(entry) && !entry.todo && !entry.gone
}

export function isActivityInboxEntryUnread(entry: ActivityInboxEntry): boolean {
  return hasReadState(entry) && !entry.read
}

/** To-dos and messages have no read control and stay until resolved or cleared. */
export function needsActivityInboxAttention(entry: ActivityInboxEntry): boolean {
  return !hasReadState(entry) || entry.todo === true || !entry.read
}

/** A live agent turn (a failed main agent with subagents still running) keeps its row until it settles. */
export function isActivityInboxEntryClearable(entry: ActivityInboxEntry): boolean {
  if (entry.kind === 'message') {
    return true
  }
  if (!isActivityInboxEntryNews(entry)) {
    return false
  }
  return entry.kind !== 'agent' || entry.thread.currentAgentState === null
}
