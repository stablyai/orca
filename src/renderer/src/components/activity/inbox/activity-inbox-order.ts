// The inbox's order, by the time each row shows: reading or re-marking a row never moves it; new activity does.
import type { ActivityInboxEntry } from './activity-inbox-entries'

/** Newest first; rows at the same time order by key. */
export function orderActivityInboxEntries(
  entries: readonly ActivityInboxEntry[]
): ActivityInboxEntry[] {
  return [...entries].sort((a, b) => b.at - a.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}
