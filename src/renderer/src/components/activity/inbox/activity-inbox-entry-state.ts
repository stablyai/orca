// What you can do to one inbox row. To-dos (an agent blocked on you, an access request, an old host's bot item)
// are answered, not read or cleared; a row kept only because you opened it (`gone`) has nothing left to mark.
import type { ActivityInboxEntry } from './activity-inbox-entries'

type ReadableEntry = Exclude<ActivityInboxEntry, { kind: 'access' | 'message' }>

export function hasReadState(entry: ActivityInboxEntry): entry is ReadableEntry {
  return entry.kind !== 'access' && entry.kind !== 'message'
}

/** Read/unread apply, and clear and select for rows other than messages: news, not a to-do. */
export function isActivityInboxEntryNews(entry: ActivityInboxEntry): boolean {
  return hasReadState(entry) && !entry.todo && !entry.gone
}

/** Rows a bulk action can take: news rows and agent messages. */
export function isActivityInboxEntryPickable(entry: ActivityInboxEntry): boolean {
  return entry.kind === 'message' || isActivityInboxEntryNews(entry)
}

export function isActivityInboxEntryUnread(entry: ActivityInboxEntry): boolean {
  return hasReadState(entry) && !entry.read
}

/** The fields counting and Unreads read; placeholder rows in fixtures carry only these. */
export type ActivityInboxCountedRow = Pick<ActivityInboxEntry, 'gone' | 'openedOnly'> & {
  read?: boolean
  todo?: true
}

/** Unreads lists it: a to-do, an unread row, or one with no read state (an access request, a message). */
export function needsActivityInboxAttention(entry: ActivityInboxCountedRow): boolean {
  return entry.todo === true || entry.read !== true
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
