import type { ActivityEventBuildCache } from '../events/activity-event-build-cache'
import type { ActivityEventHistoryIndex } from '../events/activity-event-history-index'
import type { ActivityEventsBuildOutput } from '../events/activity-live-pane-slot-cache'
import {
  arrayItemsEqual,
  buildAgentPaneThreads,
  createAgentPaneThreadReuseCache,
  resolvePaneThread,
  type AgentPaneThreadReuseCache,
  type PaneThreadInputs
} from './activity-thread-builder'
import type { AgentPaneThread } from './activity-thread-types'

type Mode = 'all' | 'live' | 'overflow'
type ThreadOrderKey = {
  latestTimestamp: number
  hasEvents: boolean
  firstEventObservedAt: number
  firstEventIsHistory: boolean
  sourceRank: number
}
type Order = Map<string, ThreadOrderKey>
type Listed = PaneThreadInputs & { thread: AgentPaneThread }
type Change = { key: string; next?: Listed; order?: ThreadOrderKey }
const MAX_PATCH_SIZE = 32

export type ThreadProjection = {
  cache: AgentPaneThreadReuseCache
  build: ActivityEventsBuildOutput | null
  order: Order | null
  journal?: ActivityEventBuildCache['deltaHistory']
  revision: number
}

export function createThreadProjection(): ThreadProjection {
  return { cache: createAgentPaneThreadReuseCache(), build: null, order: null, revision: -1 }
}

function orderKey(thread: AgentPaneThread, sourceRank: number): ThreadOrderKey {
  const first = thread.events[0]
  return {
    latestTimestamp: thread.latestTimestamp,
    hasEvents: !!first,
    firstEventObservedAt: first?.observedAt ?? 0,
    firstEventIsHistory: first?.state !== 'working',
    sourceRank
  }
}

// Reproduce the stable cold sort: first-event order (history wins ties), then live-only rows.
function compareThreadOrder(a: ThreadOrderKey, b: ThreadOrderKey): number {
  return (
    b.latestTimestamp - a.latestTimestamp ||
    Number(b.hasEvents) - Number(a.hasEvents) ||
    b.firstEventObservedAt - a.firstEventObservedAt ||
    Number(b.firstEventIsHistory) - Number(a.firstEventIsHistory) ||
    a.sourceRank - b.sourceRank
  )
}

function position(list: AgentPaneThread[], order: Order, target: ThreadOrderKey): number {
  let lo = 0
  let hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (compareThreadOrder(order.get(list[mid].paneKey)!, target) < 0) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return lo
}

function patchAgentPaneThreads(
  cache: AgentPaneThreadReuseCache,
  order: Order,
  changes: Change[]
): void {
  if (!changes.length) {
    return
  }
  const list = cache.previousList.slice()
  let changed = false
  for (const { key, next, order: target } of changes) {
    const previous = order.get(key)
    const at = previous ? position(list, order, previous) : -1
    if (!next || !target) {
      changed = true
      list.splice(at, 1)
      cache.previousByPaneKey.delete(key)
      order.delete(key)
      continue
    }
    if (
      at >= 0 &&
      (at === 0 || compareThreadOrder(order.get(list[at - 1].paneKey)!, target) < 0) &&
      (at === list.length - 1 || compareThreadOrder(target, order.get(list[at + 1].paneKey)!) < 0)
    ) {
      changed ||= list[at] !== next.thread
      list[at] = next.thread
    } else {
      changed = true
      if (at >= 0) {
        list.splice(at, 1)
      }
      list.splice(position(list, order, target), 0, next.thread)
    }
    cache.previousByPaneKey.set(key, next)
    order.set(key, target)
  }
  if (changed) {
    cache.previousList = list
  }
}

function syncOrdered(
  projection: ThreadProjection,
  index: ActivityEventHistoryIndex,
  mode: Mode,
  titles: boolean,
  delta: ReadonlySet<string> | null
): void {
  const { cache } = projection
  const reusable = cache.generatedTitlesEnabled === titles
  const patch = delta && delta.size <= MAX_PATCH_SIZE && reusable && projection.order
  const order = patch || new Map<string, ThreadOrderKey>()
  const rows = patch ? cache.previousByPaneKey : new Map<string, Listed>()
  const changed = cache.trackChanges ? new Set<string>() : null
  const pending: Change[] = []
  for (const key of patch ? delta : index.listedKeys(mode)) {
    const inputs = index.readPane(key, mode)
    const previous = cache.previousByPaneKey.get(key)
    if (!inputs) {
      if (previous && patch) {
        changed?.add(key)
        pending.push({ key })
      }
      continue
    }
    const thread = resolvePaneThread(key, inputs, previous, titles, reusable)
    if (thread !== previous?.thread) {
      changed?.add(key)
    } else if (patch && order.get(key)?.sourceRank === inputs.sourceRank) {
      continue
    }
    const next = { ...inputs, thread }
    const target = orderKey(thread, inputs.sourceRank)
    if (patch) {
      pending.push({ key, next, order: target })
    } else {
      rows.set(key, next)
      order.set(key, target)
    }
  }
  if (patch) {
    patchAgentPaneThreads(cache, order, pending)
  } else {
    if (changed) {
      for (const key of cache.previousByPaneKey.keys()) {
        if (!rows.has(key)) {
          changed.add(key)
        }
      }
    }
    const list = Array.from(rows.values(), (row) => row.thread)
    list.sort((a, b) => compareThreadOrder(order.get(a.paneKey)!, order.get(b.paneKey)!))
    if (!arrayItemsEqual(cache.previousList, list)) {
      cache.previousList = list
    }
    cache.previousByPaneKey = rows
  }
  projection.order = order
  cache.generatedTitlesEnabled = titles
  cache.changedPaneKeys = changed
}

function fallback(
  mode: Mode,
  build: ActivityEventsBuildOutput,
  titles: boolean,
  cache: AgentPaneThreadReuseCache
): void {
  const { events, liveAgentByPaneKey, paneEntryByPaneKey } = build
  const listed = mode === 'overflow' ? new Set(events.map((event) => event.entry.paneKey)) : null
  buildAgentPaneThreads(
    {
      events: listed
        ? build.readOverflow.filter(
            ({ entry }) => !listed.has(entry.paneKey) && !liveAgentByPaneKey[entry.paneKey]
          )
        : mode === 'live'
          ? events.filter(({ entry }) => liveAgentByPaneKey[entry.paneKey])
          : events,
      liveAgentByPaneKey: listed ? {} : liveAgentByPaneKey,
      paneEntryByPaneKey,
      generatedTitlesEnabled: titles
    },
    cache
  )
}

export function projectAgentPaneThreadsForMode(
  mode: Mode,
  events: ActivityEventBuildCache,
  build: ActivityEventsBuildOutput,
  titles: boolean,
  projection: ThreadProjection
): AgentPaneThread[] {
  const { historyIndex, deltaHistory } = events
  if (historyIndex && events.lastResult?.output === build) {
    const delta =
      projection.journal === deltaHistory ? deltaHistory.since(projection.revision) : null
    syncOrdered(projection, historyIndex, mode, titles, delta)
  } else {
    fallback(mode, build, titles, projection.cache)
    projection.order = null
  }
  projection.journal = deltaHistory
  projection.revision = deltaHistory.cursor()
  projection.build = build
  return projection.cache.previousList
}
