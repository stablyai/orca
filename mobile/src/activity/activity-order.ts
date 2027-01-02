// The desktop inbox's order under Unreads (activity-inbox-order.ts): unread above read, newest first within each. A
// row keeps the group it was first listed in for the visit, so marking it read never moves it out from under a thumb.
import { useMemo, useState } from 'react'
import { activityEntryUnread, type ActivityEntry } from './activity-entries'

type Rank = Readonly<{ at: number; top: boolean }>
type Ranks = ReadonlyMap<string, Rank>

const NO_RANKS: Ranks = new Map()

/** New activity on a row (`at` moved) ranks it afresh. */
function rankEntries(committed: Ranks, entries: readonly ActivityEntry[]): Ranks {
  return new Map(
    entries.map((entry) => {
      const kept = committed.get(entry.key)
      return [
        entry.key,
        kept?.at === entry.at ? kept : { at: entry.at, top: activityEntryUnread(entry) }
      ]
    })
  )
}

function sameRanks(a: Ranks, b: Ranks): boolean {
  return a.size === b.size && [...b].every(([key, rank]) => a.get(key) === rank)
}

/** `entries` (newest first) in inbox order; a visit starts each time the tab becomes `active`. */
export function useActivityOrder(
  entries: readonly ActivityEntry[],
  active: boolean
): readonly ActivityEntry[] {
  const [visit, setVisit] = useState({ active, ranks: NO_RANKS })
  const starting = active && !visit.active
  const committed = starting ? NO_RANKS : visit.ranks
  const ranks = useMemo(() => rankEntries(committed, entries), [committed, entries])
  const changed = !sameRanks(committed, ranks)
  if (visit.active !== active || changed) {
    setVisit({ active, ranks: changed ? ranks : committed })
  }
  return useMemo(() => {
    const top = (entry: ActivityEntry) => ranks.get(entry.key)?.top === true
    return [...entries.filter(top), ...entries.filter((entry) => !top(entry))]
  }, [entries, ranks])
}
