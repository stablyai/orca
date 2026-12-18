// What you can do to one inbox row. To-dos (an agent blocked on you, an access request, an old host's bot item)
// are answered, not read or cleared; a row kept only because you opened it (`gone`) has nothing left to mark.
import type { ActivityInboxEntry } from './activity-inbox-entries'

/** Read/unread, clear and select apply: news, not a to-do, a running chat or a live-only one. */
export function isActivityInboxEntryNews(entry: ActivityInboxEntry): boolean {
  return (
    entry.kind !== 'access' &&
    !entry.todo &&
    !entry.gone &&
    !(entry.kind === 'agent' && (entry.running || entry.liveOnly))
  )
}

export function isActivityInboxEntryUnread(entry: ActivityInboxEntry): boolean {
  return entry.kind !== 'access' && !entry.read
}

/**
 * Shown under Unreads: a to-do always is, and so is a bot's item while it is in Needs you, read or not (its
 * bot's Home counts it until it is answered); other news only while unread.
 */
export function needsActivityInboxAttention(entry: ActivityInboxEntry): boolean {
  return entry.kind === 'access' || entry.kind === 'item' || entry.todo === true || !entry.read
}

/** A live agent turn (a failed main agent with subagents still running) keeps its row until it settles. */
export function isActivityInboxEntryClearable(entry: ActivityInboxEntry): boolean {
  if (!isActivityInboxEntryNews(entry)) {
    return false
  }
  return entry.kind !== 'agent' || entry.thread.currentAgentState === null
}

/**
 * The rows opening `entry` keeps listed under Unreads, read or not: an agent or a bot item (a to-do too) stays until
 * you flip Unreads or leave, even once it is answered while its popover is open. An access request has no kept row:
 * once decided it leaves, opened or not.
 */
export function keptListedOnOpen(entry: ActivityInboxEntry): string[] {
  return entry.kind === 'access' ? [] : [entry.key]
}
