// The inbox's order: newest first; with Unreads on, unread (and every to-do) above read, newest first within each. A
// row keeps the group it was first listed in for the visit, as a bot's Home ranks against the seen mark it opened with:
// reading a row, re-marking it unread or Mark all read never moves it out from under an anchored popover or the
// keyboard cursor.
import type { ActivityInboxEntry } from './activity-inbox-entries'

/** First under Unreads: unread news, and every to-do (an access request, a blocked agent, an older host's item). */
export function sortsAsUnread(entry: ActivityInboxEntry): boolean {
  return entry.kind === 'access' || entry.todo === true || !entry.read
}

type Rank = Readonly<{ at: number; top: boolean }>

/** Each listed row's group as the visit last committed it, by entry key. */
export type ActivityInboxRanks = ReadonlyMap<string, Rank>

export const NO_ACTIVITY_INBOX_RANKS: ActivityInboxRanks = new Map()

/**
 * The entries in inbox order, against the ranks the visit committed, and the ranks to commit next. Pure: nothing is
 * changed, so a render React discards (or repeats) leaves the committed ranks as they were. A row keeps its committed
 * group while its time is unchanged; a new row, or one whose time moved (new activity, which moves it today anyway),
 * ranks by its read state now. The next ranks hold only the rows given, and are the same whether Unreads is on or off.
 */
export function orderActivityInboxEntries(
  committed: ActivityInboxRanks,
  entries: readonly ActivityInboxEntry[],
  unreadsOnly: boolean
): { ordered: ActivityInboxEntry[]; ranks: ActivityInboxRanks } {
  const ranks = new Map<string, Rank>()
  for (const entry of entries) {
    const kept = committed.get(entry.key)
    ranks.set(
      entry.key,
      kept !== undefined && kept.at === entry.at
        ? kept
        : { at: entry.at, top: sortsAsUnread(entry) }
    )
  }
  const top = (entry: ActivityInboxEntry): number => (ranks.get(entry.key)?.top ? 1 : 0)
  const ordered = [...entries].sort(
    (a, b) =>
      (unreadsOnly ? top(b) - top(a) : 0) ||
      b.at - a.at ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  )
  return { ordered, ranks }
}

/** Whether two rank maps say the same, so committing the newer would change nothing. */
export function sameActivityInboxRanks(a: ActivityInboxRanks, b: ActivityInboxRanks): boolean {
  if (a === b) {
    return true
  }
  if (a.size !== b.size) {
    return false
  }
  for (const [key, rank] of a) {
    const other = b.get(key)
    if (other === undefined || other.at !== rank.at || other.top !== rank.top) {
      return false
    }
  }
  return true
}
