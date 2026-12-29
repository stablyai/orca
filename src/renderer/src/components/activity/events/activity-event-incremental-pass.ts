import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { ActivityEvent, ActivityLiveAgentSnapshot } from '../threads/activity-thread-types'
import type { ActivityEventBuildCache } from './activity-event-build-cache'
import type { BuildActivityEventsArgs } from './activity-event-builder'
import { capActivityEventsWithHistory, mergeActivityEventsWithHistory } from './activity-event-cap'
import {
  assembleFromCachedSlots,
  patchLiveAgentRecord,
  patchPaneEntryRecord
} from './activity-event-collector'
import {
  setCachedLivePaneSlot,
  type ActivityBuildInputDiff,
  type ActivityEventsBuildOutput,
  type CachedActivityEventsResult,
  type LiveBuildSnapshot,
  type LivePaneCacheSlot
} from './activity-live-pane-slot-cache'

// Only inbox readers index overflow. Carry the index through unrelated working-pane updates.
let overflowIndexes = new WeakMap<ActivityEventsBuildOutput, ReadonlySet<string>>()
export function clearOverflowIndexes(): void {
  overflowIndexes = new WeakMap()
}

export function overflowIndex(build: ActivityEventsBuildOutput): ReadonlySet<string> {
  let index = overflowIndexes.get(build)
  if (!index) {
    index = new Set(build.readOverflow.map((event) => event.entry.paneKey))
    overflowIndexes.set(build, index)
  }
  return index
}

type PaneRefresh = {
  previous: WeakRef<ActivityEventsBuildOutput>
  keys: ReadonlySet<string>
  events: ReadonlyMap<ActivityEvent, ActivityEvent>
}

const refreshes = new WeakMap<ActivityEventsBuildOutput, PaneRefresh>()

export function activityPaneRefresh(
  previous: ActivityEventsBuildOutput,
  next: ActivityEventsBuildOutput
) {
  const refresh = refreshes.get(next)
  return refresh?.previous.deref() === previous ? refresh : undefined
}

// Content edits keep the same slots across snapshots, including on either side of the history cap.
const eventPositions = new WeakMap<ActivityEvent[], Map<string, number>>()

function replaceEvents(rows: ActivityEvent[], changes: ReadonlyMap<ActivityEvent, ActivityEvent>) {
  if (!rows.length || !changes.size) {
    return rows
  }
  let positions = eventPositions.get(rows)
  if (!positions) {
    positions = new Map()
    for (let i = 0; i < rows.length; i++) {
      positions.set(rows[i].id, i)
    }
    eventPositions.set(rows, positions)
  }
  let result = rows
  for (const [before, after] of changes) {
    const at = positions.get(before.id)
    if (at !== undefined) {
      if (result === rows) {
        result = rows.slice()
        eventPositions.set(result, positions)
      }
      result[at] = after
    }
  }
  return result
}

function collectReplacements(
  changes: Map<ActivityEvent, ActivityEvent>,
  previous: readonly ActivityEvent[],
  next: readonly ActivityEvent[]
): boolean {
  if (previous.length !== next.length) {
    return false
  }
  for (let i = 0; i < previous.length; i++) {
    const before = previous[i]
    const after = next[i]
    if (before.id !== after.id || before.unread !== after.unread) {
      return false
    }
    if (before !== after) {
      changes.set(before, after)
    }
  }
  return true
}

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
export function collectIncrementalDirtyPaneKeys(
  cache: ActivityEventBuildCache,
  previousLive: LiveBuildSnapshot,
  previousResult: CachedActivityEventsResult,
  diff: ActivityBuildInputDiff
): Set<string> | null {
  const { args } = diff
  const statuses = args.agentStatusByPaneKey
  if (
    previousResult.hasAliasedOrDuplicatePaneKey ||
    !diff.sameProjection ||
    !diff.sameRowOwnersRevision ||
    statuses.replacementCount !== 0 ||
    statuses.refreshKeys.length !== 0 ||
    !diff.forwardClock ||
    !diff.sameOwnerGeneration ||
    !diff.sameRepresentedTabs ||
    !diff.sameOrchestration ||
    diff.hasUnsupported ||
    !diff.sameMigrationUnsupported ||
    diff.knownChangedTabIds === null ||
    diff.hasReadMarkAliases ||
    cache.live.size !== statuses.size
  ) {
    return null
  }
  const statusChanges = statuses.projection.changesSince(previousLive.cursor)
  const ackChanges = diff.sameAck
    ? EMPTY_KEY_SET
    : addressedRecordKeys(args.acknowledgedAgentsByPaneKey, previousLive.acknowledged)
  const clearedChanges = diff.sameCleared
    ? EMPTY_KEY_SET
    : addressedRecordKeys(args.activityClearedAtByPaneKey, previousLive.cleared)
  const ptyChanges = diff.samePtyIds
    ? EMPTY_KEY_SET
    : addressedRecordKeys(diff.ptyIdsByTabId, previousLive.ptyIdsByTabId)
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
  for (const tabId of diff.knownChangedTabIds) {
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
// oxlint-disable-next-line complexity -- each branch is a case that must fall back to the full rebuild.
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
  // Equal positions and read flags keep both the history budget and the order of tied panes.
  let replacements: Map<ActivityEvent, ActivityEvent> | null = new Map()
  let anyEventsChanged = false
  let historyChanged = false
  let hasAliasedPaneKey = false

  for (const paneKey of dirtyPaneKeys) {
    const entry = statuses.get(paneKey)
    if (!entry) {
      replacements = null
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
    if (entry.paneKey !== paneKey || (nextBuild && nextBuild.rowEntry.paneKey !== paneKey)) {
      hasAliasedPaneKey = true
    }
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
      if (replacements && !collectReplacements(replacements, prevEvents, nextEvents)) {
        replacements = null
      }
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

  if (hasAliasedPaneKey) {
    return assembleFromCachedSlots(cache, args, true)
  }

  const paneEntryByPaneKey = patchPaneEntryRecord(
    previousResult.output.paneEntryByPaneKey,
    rowEntryUpdates,
    cache,
    statuses
  )
  const liveAgentByPaneKey = patchLiveAgentRecord(
    previousResult.output.liveAgentByPaneKey,
    liveUpdates,
    cache,
    statuses
  )

  let events = previousResult.output.events
  // Derived from history only, so a working-only change keeps it.
  let readOverflow = previousResult.output.readOverflow
  let history = previousResult.history
  let working = previousResult.working
  if (anyEventsChanged && replacements) {
    events = replaceEvents(events, replacements)
    working = replaceEvents(working, replacements)
    if (historyChanged) {
      history = replaceEvents(history, replacements)
      readOverflow = replaceEvents(readOverflow, replacements)
    }
  } else if (anyEventsChanged) {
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
      // Aliased and duplicate pane keys take the full path. Only the events need rebuilding here.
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
      readOverflow = capped.readOverflow
      history = capped.history
      working = capped.working
    }
  }

  const output: ActivityEventsBuildOutput =
    events === previousResult.output.events &&
    readOverflow === previousResult.output.readOverflow &&
    liveAgentByPaneKey === previousResult.output.liveAgentByPaneKey &&
    paneEntryByPaneKey === previousResult.output.paneEntryByPaneKey
      ? previousResult.output
      : { events, readOverflow, liveAgentByPaneKey, paneEntryByPaneKey }
  const prior = previousResult.output
  if (output !== prior && replacements) {
    refreshes.set(output, {
      previous: new WeakRef(prior),
      keys: dirtyPaneKeys,
      events: replacements
    })
  }
  const index = overflowIndexes.get(prior)
  if (index && output !== prior && readOverflow === prior.readOverflow) {
    let reusable = true
    for (const key of dirtyPaneKeys) {
      if (index.has(key) && !(prior.liveAgentByPaneKey[key] && liveAgentByPaneKey[key])) {
        reusable = false
        break
      }
    }
    if (reusable) {
      overflowIndexes.set(output, index)
    }
  }
  return { output, history, working, hasAliasedOrDuplicatePaneKey: false }
}
