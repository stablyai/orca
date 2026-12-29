// What you can do to one inbox row. To-dos (an agent blocked on you, an access request, an old host's bot item)
// are answered, not read or cleared; a row kept only because you opened it (`gone`) has nothing left to mark.
import type { ActivityInboxEntry } from './activity-inbox-entries'

/** Clear and select apply: news, not a to-do. An agent's message is news with no read state. */
export function isActivityInboxEntryNews(entry: ActivityInboxEntry): boolean {
  return entry.kind !== 'access' && !entry.todo && !entry.gone
}

export function hasReadState(
  entry: ActivityInboxEntry
): entry is Extract<ActivityInboxEntry, { read: boolean }> {
  return entry.kind === 'agent' || entry.kind === 'item'
}

export function isActivityInboxEntryUnread(entry: ActivityInboxEntry): boolean {
  return hasReadState(entry) && !entry.read
}

/** To-dos have no read control and stay until resolved. */
export function needsActivityInboxAttention(entry: ActivityInboxEntry): boolean {
  return !hasReadState(entry) || entry.todo === true || !entry.read
}

/** A live agent turn (a failed main agent with subagents still running) keeps its row until it settles. */
export function isActivityInboxEntryClearable(entry: ActivityInboxEntry): boolean {
  if (!isActivityInboxEntryNews(entry)) {
    return false
  }
  return entry.kind !== 'agent' || entry.thread.currentAgentState === null
}
