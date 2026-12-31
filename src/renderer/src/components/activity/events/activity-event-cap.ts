import type { ActivityEvent } from '../threads/activity-thread-types'

// Cap each pane’s history so one busy pane cannot crowd out others; export the bound to skip unused history construction.
export const EVENTS_PER_PANE_CAP = 5

const ACTIVITY_EVENTS_CAP = 80
const NO_EVENTS: ActivityEvent[] = []

const newestFirst = (a: ActivityEvent, b: ActivityEvent): number => b.observedAt - a.observedAt

/**
 * Index of each pane's first non-working event in newest-first order (earliest index on ties), and each pane's newest
 * reply when it is unread behind that head: the inbox lists it while a later turn runs.
 */
function reservedPaneEvents(events: ActivityEvent[]): {
  heads: number[]
  unreadReplies: ActivityEvent[]
} {
  const heads: number[] = []
  const newestReplies: (number | undefined)[] = []
  const headSlotByPaneKey = new Map<string, number>()
  let runPaneKey: string | undefined
  let runSlot = -1
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    if (event.state === 'working') {
      continue
    }
    // A pane's events arrive together, so the lookup runs once per pane rather than per event.
    if (event.entry.paneKey !== runPaneKey) {
      runPaneKey = event.entry.paneKey
      const slot = headSlotByPaneKey.get(runPaneKey)
      if (slot === undefined) {
        runSlot = heads.length
        headSlotByPaneKey.set(runPaneKey, runSlot)
        heads.push(index)
        newestReplies.push(event.state === 'done' ? index : undefined)
        continue
      }
      runSlot = slot
    }
    if (event.state === 'done') {
      const reply = newestReplies[runSlot]
      if (reply === undefined || event.observedAt > events[reply].observedAt) {
        newestReplies[runSlot] = index
      }
    }
    if (event.observedAt > events[heads[runSlot]].observedAt) {
      heads[runSlot] = index
    }
  }
  const unreadReplies: ActivityEvent[] = []
  newestReplies.forEach((reply, slot) => {
    if (reply !== undefined && reply !== heads[slot] && events[reply].unread) {
      unreadReplies.push(events[reply])
    }
  })
  return { heads, unreadReplies: unreadReplies.sort(newestFirst) }
}

/** Stable merge of two newest-first lists; `first` wins ties, as in a stable sort of first ++ second. */
function mergeNewestFirst(first: ActivityEvent[], second: ActivityEvent[]): ActivityEvent[] {
  const merged: ActivityEvent[] = []
  let i = 0
  let j = 0
  while (i < first.length && j < second.length) {
    merged.push(second[j].observedAt > first[i].observedAt ? second[j++] : first[i++])
  }
  while (i < first.length) {
    merged.push(first[i++])
  }
  while (j < second.length) {
    merged.push(second[j++])
  }
  return merged
}

type CappedActivityEvents = {
  events: ActivityEvent[]
  /** Read pane heads past the budget, newest first: only the inbox lists them, since it keeps read rows. */
  readOverflow: ActivityEvent[]
  /** Capped non-working events in newest-first order, reusable when only working events change. */
  history: ActivityEvent[]
  /** Working events in source order before sorting. */
  working: ActivityEvent[]
}

export function mergeActivityEventsWithHistory(
  history: ActivityEvent[],
  workingInSourceOrder: ActivityEvent[]
): ActivityEvent[] {
  return mergeNewestFirst(history, [...workingInSourceOrder].sort(newestFirst))
}

export function capActivityEventsWithHistory(events: ActivityEvent[]): CappedActivityEvents {
  // Live turns already have uncapped snapshots; they must not evict retained history.
  const working = events.filter((event) => event.state === 'working')
  const { heads, unreadReplies } = reservedPaneEvents(events)
  if (heads.length >= ACTIVITY_EVENTS_CAP) {
    // The reserve pass fills the history budget with pane heads, so older history needs no sorting.
    heads.sort((a, b) => events[b].observedAt - events[a].observedAt || a - b)
    // Unread pane heads must remain reachable even after read panes fill the history budget.
    const headHistory: ActivityEvent[] = []
    const readOverflow: ActivityEvent[] = []
    heads.forEach((index, rank) => {
      ;(rank < ACTIVITY_EVENTS_CAP || events[index].unread ? headHistory : readOverflow).push(
        events[index]
      )
    })
    const history = mergeNewestFirst(headHistory, unreadReplies)
    return {
      events: mergeActivityEventsWithHistory(history, working),
      readOverflow,
      history,
      working
    }
  }
  const sorted = events
    .filter((event) => event.state !== 'working')
    .sort((a, b) => b.observedAt - a.observedAt)
  const perPaneCount = new Map<string, number>()
  const includedEventIds = new Set<string>()
  const capped: ActivityEvent[] = []
  // Reserve one newest event per pane, plus its unread reply, before filling the 80-event budget; otherwise long
  // histories can hide whole panes.
  for (const event of sorted) {
    const paneKey = event.entry.paneKey
    if (perPaneCount.has(paneKey)) {
      continue
    }
    if (capped.length >= ACTIVITY_EVENTS_CAP) {
      break
    }
    perPaneCount.set(paneKey, 1)
    includedEventIds.add(event.id)
    capped.push(event)
  }
  for (const reply of unreadReplies) {
    perPaneCount.set(reply.entry.paneKey, 2)
    includedEventIds.add(reply.id)
    capped.push(reply)
  }
  for (const event of sorted) {
    if (includedEventIds.has(event.id)) {
      continue
    }
    if (capped.length >= ACTIVITY_EVENTS_CAP) {
      break
    }
    const paneKey = event.entry.paneKey
    const count = perPaneCount.get(paneKey) ?? 0
    if (count >= EVENTS_PER_PANE_CAP) {
      continue
    }
    perPaneCount.set(paneKey, count + 1)
    includedEventIds.add(event.id)
    capped.push(event)
  }
  const history = capped.sort(newestFirst)
  return {
    events: mergeActivityEventsWithHistory(history, working),
    readOverflow: NO_EVENTS,
    history,
    working
  }
}
