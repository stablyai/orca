import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { ActivityEvent, ActivityLiveAgentSnapshot } from '../threads/activity-thread-types'
import type { PaneBuild } from './activity-event-build-cache'
import {
  ACTIVITY_EVENTS_CAP,
  capSmallActivityHistory,
  mergeNewestFirst
} from './activity-event-cap'
import {
  collectOrdered,
  collectOrderedRange,
  collectFromRank,
  insertOrderedNode,
  nthOrderedItem,
  removeOrderedNode,
  type OrderedIndex
} from './activity-ordered-index'

type Source = { paneKey: string; sourceRank: number }
type Ranked<T> = Source & { value: T }
type Head = Ranked<ActivityEvent>
type IndexedPane = Source & {
  row?: Ranked<AgentStatusEntry>
  live?: Ranked<ActivityLiveAgentSnapshot>
  head?: Head
  working?: Head
  history: ActivityEvent[]
}
type SmallHistory = { events: ActivityEvent[]; byPane: Map<string, ActivityEvent[]> }
const NO_EVENTS: ActivityEvent[] = []

function compareSource(a: Source, b: Source): number {
  return a.sourceRank - b.sourceRank
}

function compareHead(a: Head, b: Head): number {
  return b.value.observedAt - a.value.observedAt || compareSource(a, b)
}

function replaceRanked<T>(
  tree: OrderedIndex<T>,
  before: T | undefined,
  after: T | undefined,
  compare: (a: T, b: T) => number,
  tagged = false
): OrderedIndex<T> {
  if (before === after) {
    return tree
  }
  const rest = before ? removeOrderedNode(tree, before, compare) : tree
  return after ? insertOrderedNode(rest, after, compare, tagged) : rest
}

function sameEvents(a: ActivityEvent[], b: ActivityEvent[]): boolean {
  return a === b || (a.length === b.length && a.every((event, i) => event === b[i]))
}

function ranked<T>(
  source: Source,
  value: T | undefined | null,
  previous?: Ranked<T>
): Ranked<T> | undefined {
  if (value == null) {
    return undefined
  }
  return previous?.value === value && previous.sourceRank === source.sourceRank
    ? previous
    : { paneKey: source.paneKey, sourceRank: source.sourceRank, value }
}

function overflow(head: Head | undefined, cutoff: Head | null): boolean {
  return !!(head && cutoff && !head.value.unread && compareHead(head, cutoff) > 0)
}

export function orderedHeads(tree: OrderedIndex<Head>, readOverflow: boolean): Head[] {
  const heads: Head[] = []
  if (!readOverflow) {
    collectOrdered(tree, heads, ACTIVITY_EVENTS_CAP)
  }
  collectFromRank(tree, ACTIVITY_EVENTS_CAP, !readOverflow, heads)
  return heads
}

export class ActivityEventHistoryIndex {
  readonly panes = new Map<string, IndexedPane>()
  private nextSourceRank = 0
  headTree: OrderedIndex<Head> = null
  workingTree: OrderedIndex<Head> = null
  liveSourceTree: OrderedIndex<Ranked<ActivityLiveAgentSnapshot>> = null
  paneEntrySourceTree: OrderedIndex<Ranked<AgentStatusEntry>> = null
  small: SmallHistory | null = null
  private cutoff: Head | null = null

  private indexPane(key: string, build: PaneBuild | null, previous?: IndexedPane): IndexedPane {
    const source = { paneKey: key, sourceRank: previous?.sourceRank ?? this.nextSourceRank++ }
    const events = build?.events ?? NO_EVENTS
    const history = events.filter((event) => event.state !== 'working')
    let head: ActivityEvent | undefined
    for (const event of history) {
      if (!head || event.observedAt > head.observedAt) {
        head = event
      }
    }
    // Only the current turn can yield a working event. History excludes working states.
    const working = events.find((event) => event.state === 'working')
    return {
      ...source,
      history,
      row: ranked(source, build?.rowEntry, previous?.row),
      live: ranked(source, build?.live, previous?.live),
      working: ranked(source, working, previous?.working),
      head: ranked(source, head, previous?.head)
    }
  }

  set(key: string, build: PaneBuild | null | undefined, append = false): void {
    const before = this.panes.get(key)
    const after =
      build === undefined ? undefined : this.indexPane(key, build, append ? undefined : before)
    if (after) {
      this.panes.set(key, after)
    } else {
      this.panes.delete(key)
    }
    this.headTree = replaceRanked(
      this.headTree,
      before?.head,
      after?.head,
      compareHead,
      after?.head?.value.unread
    )
    this.workingTree = replaceRanked(this.workingTree, before?.working, after?.working, compareHead)
    this.liveSourceTree = replaceRanked(
      this.liveSourceTree,
      before?.live,
      after?.live,
      compareSource
    )
    this.paneEntrySourceTree = replaceRanked(
      this.paneEntrySourceTree,
      before?.row,
      after?.row,
      compareSource
    )
  }

  finishHistory(coldHistory?: ActivityEvent[]): void {
    this.cutoff = nthOrderedItem(this.headTree, ACTIVITY_EVENTS_CAP - 1)
    if (this.cutoff) {
      this.small = null
      return
    }
    const events = coldHistory ?? this.smallHistory()
    const byPane = new Map<string, ActivityEvent[]>()
    for (const event of events) {
      const key = event.entry.paneKey
      const bucket = byPane.get(key)
      if (bucket) {
        bucket.push(event)
      } else {
        byPane.set(key, [event])
      }
    }
    this.small = { events, byPane }
  }

  private smallHistory(): ActivityEvent[] {
    const heads: Head[] = []
    collectOrdered(this.headTree, heads)
    const events = heads
      .sort(compareSource)
      .flatMap((head) => this.panes.get(head.paneKey)!.history)
    return capSmallActivityHistory(events)
  }

  patch(updates: ReadonlyMap<string, PaneBuild | null | undefined>, appended: ReadonlySet<string>) {
    const previous = this.headTree
    const cutoff = this.cutoff
    const small = this.small
    const affected = new Set<string>()
    const changedHeads = new Map<string, Head | undefined>()
    let recalculate = false
    for (const [key, build] of updates) {
      const before = this.panes.get(key)
      this.set(key, build, appended.has(key))
      const after = this.panes.get(key)
      if (before?.head !== after?.head) {
        changedHeads.set(key, before?.head)
      }
      if (
        before?.head !== after?.head ||
        !sameEvents(before?.history ?? NO_EVENTS, after?.history ?? NO_EVENTS)
      ) {
        recalculate = true
      }
      if (
        before?.row !== after?.row ||
        before?.live !== after?.live ||
        before?.working !== after?.working ||
        changedHeads.has(key)
      ) {
        affected.add(key)
      }
    }
    let historyChanged = false
    let overflowChanged = false
    if (recalculate) {
      this.finishHistory()
      const next = this.cutoff
      for (const [key, oldHead] of changedHeads) {
        const head = this.panes.get(key)?.head
        const wasOverflow = overflow(oldHead, cutoff)
        const inOverflow = overflow(head, next)
        overflowChanged ||= wasOverflow || inOverflow
        historyChanged ||= (!!oldHead && !wasOverflow) || (!!head && !inOverflow)
      }
      if (cutoff && next) {
        const crossed: Head[] = []
        const cmp = compareHead(next, cutoff)
        if (cmp > 0) {
          collectOrderedRange(this.headTree, cutoff, next, compareHead, crossed)
        } else if (cmp < 0) {
          collectOrderedRange(previous, next, cutoff, compareHead, crossed)
        }
        for (const head of crossed) {
          if (!head.value.unread && !changedHeads.has(head.paneKey)) {
            affected.add(head.paneKey)
            historyChanged = true
            overflowChanged = true
          }
        }
      } else if (small && this.small) {
        historyChanged = !sameEvents(small.events, this.small.events)
        for (const [key, events] of this.small.byPane) {
          if (!sameEvents(events, small.byPane.get(key) ?? NO_EVENTS)) {
            affected.add(key)
          }
        }
      } else {
        // A threshold crossing can change extra history on any of the <80 surviving panes.
        historyChanged = true
        for (const [key, events] of (small ?? this.small)!.byPane) {
          const crossed = overflow(this.panes.get(key)?.head, cutoff ?? next)
          if (events.length > 1 || crossed) {
            affected.add(key)
            overflowChanged ||= crossed
          }
        }
      }
    }
    return { affected, historyChanged, overflowChanged }
  }

  listedKeys(mode: 'all' | 'live' | 'overflow'): Set<string> {
    const keys = new Set<string>()
    if (mode !== 'live') {
      for (const head of orderedHeads(this.headTree, mode === 'overflow')) {
        keys.add(head.paneKey)
      }
    }
    if (mode !== 'overflow') {
      const live: Ranked<ActivityLiveAgentSnapshot>[] = []
      collectOrdered(this.liveSourceTree, live)
      for (const entry of live) {
        keys.add(entry.paneKey)
      }
    }
    return keys
  }

  readPane(key: string, mode: 'all' | 'live' | 'overflow') {
    const pane = this.panes.get(key)
    if (!pane || (mode === 'live' && !pane.live)) {
      return undefined
    }
    const { live, row, working, head, sourceRank } = pane
    const inOverflow = overflow(head, this.cutoff)
    if (mode === 'overflow') {
      return head && inOverflow && !live && !working
        ? { sourceRank, events: [head.value], live: undefined, paneEntry: row?.value }
        : undefined
    }
    if (!live && (!head || inOverflow)) {
      return undefined
    }
    const history = this.small?.byPane.get(key) ?? (head && !inOverflow ? [head.value] : NO_EVENTS)
    const events = working ? mergeNewestFirst(history, [working.value]) : history
    return { sourceRank, events, live: live?.value, paneEntry: row?.value }
  }
}
