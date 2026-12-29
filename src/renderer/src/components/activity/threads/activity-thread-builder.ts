import { publishReplacements, tracksReplacements } from './activity-thread-replacements'
import {
  paneTitleForEntry,
  paneTitleForEvent,
  statusPreviewForEntry
} from './activity-thread-presentation'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type {
  ActivityEvent,
  ActivityLiveAgentSnapshot,
  AgentPaneThread
} from './activity-thread-types'

type CachedPane = PaneThreadInputs & { thread: AgentPaneThread; order: number; position: number }

type PaneThreadInputs = {
  events: readonly ActivityEvent[]
  live: ActivityLiveAgentSnapshot | undefined
  paneEntry: AgentStatusEntry | undefined
}

/** Reuse unchanged thread objects and list identity so memoized rows/search caches survive unrelated store writes. */
export type AgentPaneThreadReuseCache = {
  previousByPaneKey: Map<string, CachedPane>
  previousList: AgentPaneThread[]
  generatedTitlesEnabled?: boolean
  /** Set by a reader of build changes; without one, builds skip the bookkeeping. */
  trackChanges?: boolean
  /** Panes whose thread was added, replaced or dropped by the last build; null when untracked. */
  changedPaneKeys: ReadonlySet<string> | null
}

export function createAgentPaneThreadReuseCache(): AgentPaneThreadReuseCache {
  return { previousByPaneKey: new Map(), previousList: [], changedPaneKeys: null }
}

const NO_EVENTS: readonly ActivityEvent[] = []

function arrayItemsEqual<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false
    }
  }
  return true
}

// Upstream preserves event/snapshot identity, making reference equality a valid change detector.
function reuseThreadIfEqual(
  previous: AgentPaneThread | undefined,
  next: AgentPaneThread
): AgentPaneThread {
  if (
    previous !== undefined &&
    previous.paneKey === next.paneKey &&
    previous.paneTitle === next.paneTitle &&
    previous.worktree === next.worktree &&
    previous.repo === next.repo &&
    previous.tab === next.tab &&
    previous.agentType === next.agentType &&
    previous.currentAgentState === next.currentAgentState &&
    previous.currentAgentEntry === next.currentAgentEntry &&
    previous.paneEntry === next.paneEntry &&
    previous.responsePreview === next.responsePreview &&
    previous.latestTimestamp === next.latestTimestamp &&
    previous.latestEvent === next.latestEvent &&
    previous.migrationUnsupportedPtyId === next.migrationUnsupportedPtyId &&
    previous.unread === next.unread &&
    arrayItemsEqual(previous.events, next.events)
  ) {
    return previous
  }
  return next
}

/** One pane's thread from its events (newest first) and live turn. */
export function buildPaneThread(
  paneKey: string,
  { events, live, paneEntry }: PaneThreadInputs,
  generatedTitlesEnabled: boolean
): AgentPaneThread {
  let thread: AgentPaneThread | undefined
  for (const event of events) {
    if (!thread) {
      thread = {
        paneKey,
        paneTitle: paneTitleForEvent(event, generatedTitlesEnabled),
        worktree: event.worktree,
        repo: event.repo,
        tab: event.tab,
        agentType: event.agentType,
        currentAgentState: null,
        currentAgentEntry: null,
        paneEntry,
        responsePreview: statusPreviewForEntry(event.entry, event.state),
        latestTimestamp: event.timestamp,
        latestEvent: event,
        events: [event],
        migrationUnsupportedPtyId: event.migrationUnsupportedPtyId,
        unread: event.unread
      }
      continue
    }
    thread.events.push(event)
    thread.unread = thread.unread || event.unread
    thread.migrationUnsupportedPtyId =
      thread.migrationUnsupportedPtyId ?? event.migrationUnsupportedPtyId
    // Why max, not the latest event's: "Clear completed" cuts off at this, and must pass every event.
    thread.latestTimestamp = Math.max(thread.latestTimestamp, event.timestamp)
    if (!thread.latestEvent || event.observedAt > thread.latestEvent.observedAt) {
      thread.latestEvent = event
      thread.paneTitle = paneTitleForEvent(event, generatedTitlesEnabled)
      thread.agentType = event.agentType
      thread.tab = event.tab
      thread.responsePreview = statusPreviewForEntry(
        event.entry,
        event.state,
        thread.responsePreview
      )
    }
  }

  if (live && !thread) {
    thread = {
      paneKey,
      paneTitle: paneTitleForEntry(live.entry, live.tab, generatedTitlesEnabled),
      worktree: live.worktree,
      repo: live.repo,
      tab: live.tab,
      agentType: live.agentType,
      currentAgentState: live.state,
      currentAgentEntry: live.entry,
      paneEntry,
      responsePreview: statusPreviewForEntry(live.entry, live.entry.state),
      latestTimestamp: live.timestamp,
      latestEvent: null,
      events: [],
      migrationUnsupportedPtyId: live.migrationUnsupportedPtyId,
      unread: false
    }
  } else if (live && thread) {
    // Why: row title/time/target must follow the active turn (not historical events) so a running agent never shows the previous prompt as primary.
    thread.paneTitle = paneTitleForEntry(live.entry, live.tab, generatedTitlesEnabled)
    thread.worktree = live.worktree
    thread.repo = live.repo
    thread.tab = live.tab
    thread.agentType = live.agentType
    thread.currentAgentState = live.state
    thread.currentAgentEntry = live.entry
    thread.migrationUnsupportedPtyId ??= live.migrationUnsupportedPtyId
    thread.responsePreview = statusPreviewForEntry(
      live.entry,
      live.entry.state,
      thread.responsePreview
    )
    thread.latestTimestamp = live.timestamp
  }
  // Every listed pane has an event or a live turn.
  const built = thread!
  return { ...built, events: [...built.events].sort((a, b) => b.observedAt - a.observedAt) }
}

export function buildAgentPaneThreads(
  args: {
    events: ActivityEvent[]
    liveAgentByPaneKey: Record<string, ActivityLiveAgentSnapshot>
    paneEntryByPaneKey?: Record<string, AgentStatusEntry>
    generatedTitlesEnabled?: boolean
  },
  reuseCache?: AgentPaneThreadReuseCache
): AgentPaneThread[] {
  const generatedTitlesEnabled = args.generatedTitlesEnabled === true
  // Panes list in first-event order, then live-only panes in live order.
  const eventsByPaneKey = new Map<string, ActivityEvent[]>()
  for (const event of args.events) {
    const paneEvents = eventsByPaneKey.get(event.entry.paneKey)
    if (paneEvents) {
      paneEvents.push(event)
    } else {
      eventsByPaneKey.set(event.entry.paneKey, [event])
    }
  }
  const paneKeys = Array.from(eventsByPaneKey.keys())
  for (const paneKey of Object.keys(args.liveAgentByPaneKey)) {
    if (!eventsByPaneKey.has(paneKey)) {
      paneKeys.push(paneKey)
    }
  }

  // A thread depends only on its pane's inputs, so unchanged panes keep their thread without rebuilding it.
  const reusable = reuseCache?.generatedTitlesEnabled === generatedTitlesEnabled
  const nextByPaneKey = new Map<string, CachedPane>()
  const changedPaneKeys = reuseCache?.trackChanges ? new Set<string>() : null
  let replacements: AgentPaneThread[] | null =
    reuseCache &&
    tracksReplacements(reuseCache.previousList) &&
    reuseCache.previousList.length === paneKeys.length
      ? []
      : null
  let lastStationaryOrder = -1
  let keptPaneCount = 0
  const built = paneKeys
    .map((paneKey, index) => {
      const inputs: PaneThreadInputs = {
        events: eventsByPaneKey.get(paneKey) ?? NO_EVENTS,
        live: Object.hasOwn(args.liveAgentByPaneKey, paneKey)
          ? args.liveAgentByPaneKey[paneKey]
          : undefined,
        paneEntry: args.paneEntryByPaneKey?.[paneKey]
      }
      const previous = reuseCache?.previousByPaneKey.get(paneKey)
      const thread =
        reusable &&
        previous !== undefined &&
        previous.live === inputs.live &&
        previous.paneEntry === inputs.paneEntry &&
        arrayItemsEqual(previous.events, inputs.events)
          ? previous.thread
          : reuseThreadIfEqual(
              previous?.thread,
              buildPaneThread(paneKey, inputs, generatedTitlesEnabled)
            )
      if (replacements) {
        if (!previous) {
          replacements = null
        } else {
          // A source reorder can swap tied rows even when their objects are unchanged.
          if (previous.thread.latestTimestamp === thread.latestTimestamp) {
            if (previous.order < lastStationaryOrder) {
              replacements = null
            }
            lastStationaryOrder = previous.order
          }
          if (previous.thread !== thread) {
            replacements?.push(thread)
          }
        }
      }
      nextByPaneKey.set(paneKey, { ...inputs, thread, order: index, position: -1 })
      if (changedPaneKeys) {
        keptPaneCount += Number(previous !== undefined)
        if (previous?.thread !== thread) {
          changedPaneKeys.add(paneKey)
        }
      }
      return thread
    })
    .sort((a, b) => b.latestTimestamp - a.latestTimestamp)

  if (!reuseCache) {
    return built
  }
  const result = arrayItemsEqual(reuseCache.previousList, built) ? reuseCache.previousList : built
  if (changedPaneKeys && keptPaneCount < reuseCache.previousByPaneKey.size) {
    for (const paneKey of reuseCache.previousByPaneKey.keys()) {
      if (!nextByPaneKey.has(paneKey)) {
        changedPaneKeys.add(paneKey)
      }
    }
  }
  for (let i = 0; i < result.length; i++) {
    nextByPaneKey.get(result[i].paneKey)!.position = i
  }
  if (replacements && result !== reuseCache.previousList) {
    publishReplacements(
      reuseCache.previousList,
      result,
      replacements,
      snapshotIndex(nextByPaneKey, result)
    )
  }
  reuseCache.changedPaneKeys = changedPaneKeys
  reuseCache.previousList = result
  reuseCache.previousByPaneKey = nextByPaneKey
  reuseCache.generatedTitlesEnabled = generatedTitlesEnabled
  return result
}

// The cache updates in place between reorders. Previously published snapshots keep their own rows.
function snapshotIndex(index: ReadonlyMap<string, CachedPane>, rows: AgentPaneThread[]) {
  return {
    get(key: string) {
      const pane = index.get(key)
      return pane && { thread: rows[pane.position], order: pane.order }
    }
  }
}

/** Same pane membership, event order and timestamps. A structural edit uses the full builder. */
export function refreshAgentPaneThreads(
  cache: AgentPaneThreadReuseCache,
  build: {
    liveAgentByPaneKey: Record<string, ActivityLiveAgentSnapshot>
    paneEntryByPaneKey: Record<string, AgentStatusEntry>
  },
  refresh: { keys: ReadonlySet<string>; events: ReadonlyMap<ActivityEvent, ActivityEvent> }
): AgentPaneThread[] | null {
  const previous = cache.previousList
  const updates: CachedPane[] = []
  for (const key of refresh.keys) {
    const old = cache.previousByPaneKey.get(key)
    const live = build.liveAgentByPaneKey[key]
    if (!old || Boolean(old.live) !== Boolean(live)) {
      return null
    }
    const paneEntry = build.paneEntryByPaneKey[key]
    const events = old.events.map((event) => refresh.events.get(event) ?? event)
    if (old.live === live && old.paneEntry === paneEntry && arrayItemsEqual(old.events, events)) {
      continue
    }
    const inputs = { events, live, paneEntry }
    const thread = reuseThreadIfEqual(
      old.thread,
      buildPaneThread(key, inputs, cache.generatedTitlesEnabled === true)
    )
    if (thread.latestTimestamp !== old.thread.latestTimestamp) {
      return null
    }
    updates.push({ ...inputs, thread, position: old.position, order: old.order })
  }
  const replacements: AgentPaneThread[] = []
  let rows = previous
  for (const update of updates) {
    const { thread, position } = update
    cache.previousByPaneKey.set(thread.paneKey, update)
    if (thread !== previous[position]) {
      if (rows === previous) {
        rows = previous.slice()
      }
      rows[position] = thread
      replacements.push(thread)
    }
  }
  if (rows !== previous && tracksReplacements(previous)) {
    publishReplacements(previous, rows, replacements, snapshotIndex(cache.previousByPaneKey, rows))
  }
  cache.previousList = rows
  cache.changedPaneKeys = cache.trackChanges
    ? new Set(replacements.map((thread) => thread.paneKey))
    : null
  return rows
}
