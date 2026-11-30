import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { ActivityEvent, ActivityLiveAgentSnapshot } from '../threads/activity-thread-types'
import type { ActivityEventBuildCache } from './activity-event-build-cache'
import type { BuildActivityEventsArgs } from './activity-event-builder'
import { capActivityEventsWithHistory, mergeActivityEventsWithHistory } from './activity-event-cap'
import {
  setCachedLivePaneSlot,
  type ActivityEventsBuildOutput,
  type CachedActivityEventsResult,
  type LiveBuildSnapshot,
  type LivePaneCacheSlot
} from './activity-live-pane-slot-cache'

const EMPTY_EVENTS: readonly ActivityEvent[] = []
const EMPTY_KEY_SET: ReadonlySet<string> = new Set()

function sameEventList(a: readonly ActivityEvent[], b: readonly ActivityEvent[]): boolean {
  if (a === b) {
    return true
  }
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

function splitPaneEvents(events: readonly ActivityEvent[]): {
  working: ActivityEvent[]
  nonWorking: ActivityEvent[]
} {
  const working: ActivityEvent[] = []
  const nonWorking: ActivityEvent[] = []
  for (const event of events) {
    if (event.state === 'working') {
      working.push(event)
    } else {
      nonWorking.push(event)
    }
  }
  return { working, nonWorking }
}

/** Addressed keys between two records, or null when a full scan is required. */
function addressedRecordKeys(
  next: Record<string, unknown> | undefined,
  previous: Record<string, unknown> | undefined
): ReadonlySet<string> | null {
  if (next === previous) {
    return EMPTY_KEY_SET
  }
  if (!next || !previous) {
    return null
  }
  const changes = readRecordChanges(next, previous)
  if (!changes) {
    return EMPTY_KEY_SET
  }
  return changes.kind === 'addressed' ? changes.keys : null
}

/** Returns the exact set of dirty pane keys when status membership, owners and global inputs hold; null otherwise. */
export function collectIncrementalDirtyPaneKeys(params: {
  cache: ActivityEventBuildCache
  previousLive: LiveBuildSnapshot
  args: BuildActivityEventsArgs
  ptyIdsByTabId: Record<string, string[]>
  rowOwnersRevision: number
  ownerGeneration: number
  sameRepresentedTabs: boolean
  sameOrchestration: boolean
  hasUnsupported: boolean
  hasReadMarkAliases: boolean
  knownChangedTabIds: ReadonlySet<string> | null
  forwardClock: boolean
}): Set<string> | null {
  const { cache, previousLive, args } = params
  const statuses = args.agentStatusByPaneKey
  if (
    statuses.projection !== previousLive.projection ||
    params.rowOwnersRevision !== previousLive.rowOwnersRevision ||
    statuses.replacementCount !== 0 ||
    statuses.refreshKeys.length !== 0 ||
    !params.forwardClock ||
    params.ownerGeneration !== previousLive.ownerGeneration ||
    !params.sameRepresentedTabs ||
    !params.sameOrchestration ||
    params.hasUnsupported ||
    previousLive.migrationUnsupportedByPtyId !== args.migrationUnsupportedByPtyId ||
    params.knownChangedTabIds === null ||
    params.hasReadMarkAliases ||
    cache.live.size !== statuses.size
  ) {
    return null
  }
  const statusChanges = statuses.projection.changesSince(previousLive.cursor)
  const ackChanges = addressedRecordKeys(
    args.acknowledgedAgentsByPaneKey,
    previousLive.acknowledged
  )
  const clearedChanges = addressedRecordKeys(args.activityClearedAtByPaneKey, previousLive.cleared)
  const ptyChanges = addressedRecordKeys(params.ptyIdsByTabId, previousLive.ptyIdsByTabId)
  if (
    statusChanges === null ||
    ackChanges === null ||
    clearedChanges === null ||
    ptyChanges === null
  ) {
    return null
  }
  const dirty = new Set(statusChanges)
  for (const paneKey of cache.deadlines.takeDue(args.now)) {
    dirty.add(paneKey)
  }
  for (const tabId of params.knownChangedTabIds) {
    for (const paneKey of cache.liveByTabId.get(tabId) ?? EMPTY_KEY_SET) {
      dirty.add(paneKey)
    }
  }
  for (const tabId of ptyChanges) {
    for (const paneKey of cache.liveByTabId.get(tabId) ?? EMPTY_KEY_SET) {
      dirty.add(paneKey)
    }
  }
  for (const paneKey of ackChanges) {
    if (cache.live.has(paneKey)) {
      dirty.add(paneKey)
    }
  }
  for (const paneKey of clearedChanges) {
    if (cache.live.has(paneKey)) {
      dirty.add(paneKey)
    }
  }
  return dirty
}

/** Rebuilds only `dirtyPaneKeys` and patches the cached result without rescanning untouched panes. */
export function applyIncrementalActivityPaneUpdates(params: {
  cache: ActivityEventBuildCache
  previousResult: CachedActivityEventsResult
  args: BuildActivityEventsArgs
  dirtyPaneKeys: ReadonlySet<string>
  buildLivePane: (
    paneKey: string,
    entry: AgentStatusEntry,
    seenCacheKeys: Set<string> | null
  ) => LivePaneCacheSlot
}): CachedActivityEventsResult {
  const { cache, previousResult, args, dirtyPaneKeys, buildLivePane } = params
  if (dirtyPaneKeys.size === 0) {
    return previousResult
  }
  const statuses = args.agentStatusByPaneKey
  const rowEntryUpdates: [string, AgentStatusEntry | undefined][] = []
  const liveUpdates: [string, ActivityLiveAgentSnapshot | null][] = []
  const dirtyWorkingByPaneKey = new Map<string, ActivityEvent[]>()
  let anyEventsChanged = false
  let historyChanged = false

  for (const paneKey of dirtyPaneKeys) {
    const entry = statuses.get(paneKey)
    if (!entry) {
      historyChanged = true
      continue
    }
    const prevSlot = cache.live.get(paneKey)
    const nextSlot = buildLivePane(paneKey, entry, null)
    setCachedLivePaneSlot(cache, paneKey, nextSlot)
    if (!nextSlot.build) {
      cache.panes.delete(nextSlot.cacheKey)
    }
    cache.deadlines.set(paneKey, nextSlot.build ? nextSlot.decaysAfter : undefined)
    const prevBuild = prevSlot?.build ?? null
    const nextBuild = nextSlot.build
    if (prevBuild?.rowEntry !== nextBuild?.rowEntry) {
      rowEntryUpdates.push([paneKey, nextBuild?.rowEntry])
    }
    if ((prevBuild?.live ?? null) !== (nextBuild?.live ?? null)) {
      liveUpdates.push([paneKey, nextBuild?.live ?? null])
    }
    const prevEvents = prevBuild?.events ?? EMPTY_EVENTS
    const nextEvents = nextBuild?.events ?? EMPTY_EVENTS
    if (!sameEventList(prevEvents, nextEvents)) {
      anyEventsChanged = true
      if (!historyChanged) {
        const prevSplit = splitPaneEvents(prevEvents)
        const nextSplit = splitPaneEvents(nextEvents)
        if (
          !sameEventList(prevSplit.nonWorking, nextSplit.nonWorking) ||
          prevSplit.working.length === 0 ||
          nextSplit.working.length === 0
        ) {
          historyChanged = true
        } else if (!sameEventList(prevSplit.working, nextSplit.working)) {
          dirtyWorkingByPaneKey.set(paneKey, nextSplit.working)
        }
      }
    }
  }

  let paneEntryByPaneKey = previousResult.output.paneEntryByPaneKey
  if (rowEntryUpdates.length > 0) {
    paneEntryByPaneKey = { ...paneEntryByPaneKey }
    for (const [paneKey, rowEntry] of rowEntryUpdates) {
      if (rowEntry === undefined) {
        delete paneEntryByPaneKey[paneKey]
      } else {
        paneEntryByPaneKey[paneKey] = rowEntry
      }
    }
  }

  let liveAgentByPaneKey = previousResult.output.liveAgentByPaneKey
  if (liveUpdates.length > 0) {
    liveAgentByPaneKey = { ...liveAgentByPaneKey }
    for (const [paneKey, live] of liveUpdates) {
      if (live === null) {
        delete liveAgentByPaneKey[paneKey]
      } else {
        liveAgentByPaneKey[paneKey] = live
      }
    }
  }

  let events = previousResult.output.events
  let history = previousResult.history
  let working = previousResult.working
  if (anyEventsChanged) {
    if (!historyChanged) {
      const nextWorking: ActivityEvent[] = []
      let skippedPaneKey: string | null = null
      for (const event of previousResult.working) {
        const key = event.entry.paneKey
        if (key === skippedPaneKey) {
          continue
        }
        const replacement = dirtyWorkingByPaneKey.get(key)
        if (replacement !== undefined) {
          for (const nextEvent of replacement) {
            nextWorking.push(nextEvent)
          }
          skippedPaneKey = key
        } else {
          skippedPaneKey = null
          nextWorking.push(event)
        }
      }
      working = nextWorking
      events = mergeActivityEventsWithHistory(history, working)
    } else {
      const allEvents: ActivityEvent[] = []
      for (const paneKey of statuses.keys()) {
        const build = cache.live.get(paneKey)?.build
        if (build) {
          for (const event of build.events) {
            allEvents.push(event)
          }
        }
      }
      const capped = capActivityEventsWithHistory(allEvents)
      events = capped.events
      history = capped.history
      working = capped.working
    }
  }

  const output: ActivityEventsBuildOutput =
    events === previousResult.output.events &&
    liveAgentByPaneKey === previousResult.output.liveAgentByPaneKey &&
    paneEntryByPaneKey === previousResult.output.paneEntryByPaneKey
      ? previousResult.output
      : { events, liveAgentByPaneKey, paneEntryByPaneKey }
  return { output, history, working }
}
