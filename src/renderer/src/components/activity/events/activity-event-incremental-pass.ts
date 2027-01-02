import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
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

/** The pane's new working events when nothing else about it changed; null when its history may have. */
function workingOnlyChange(
  previous: readonly ActivityEvent[],
  next: readonly ActivityEvent[]
): readonly ActivityEvent[] | null {
  const isWorking = (event: ActivityEvent) => event.state === 'working'
  const isHistory = (event: ActivityEvent) => event.state !== 'working'
  const working = next.filter(isWorking)
  return working.length > 0 &&
    previous.some(isWorking) &&
    sameEventList(previous.filter(isHistory), next.filter(isHistory))
    ? working
    : null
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

type BuildLivePane = (
  paneKey: string,
  entry: AgentStatusEntry,
  seenCacheKeys: Set<string> | null
) => LivePaneCacheSlot

type EventLists = ReturnType<typeof capActivityEventsWithHistory>

type DirtyPaneChanges = {
  rowEntries: [string, AgentStatusEntry | undefined][]
  live: [string, ActivityLiveAgentSnapshot | null][]
  eventsChanged: boolean
  /** Equal positions and read flags keep both the history budget and the order of tied panes; null when some differ. */
  replacements: Map<ActivityEvent, ActivityEvent> | null
  historyChanged: boolean
  /** Complete only while `historyChanged` is false. */
  workingByPaneKey: Map<string, readonly ActivityEvent[]>
  hasAliasedPaneKey: boolean
}

function rebuildPane(
  cache: ActivityEventBuildCache,
  paneKey: string,
  entry: AgentStatusEntry,
  buildLivePane: BuildLivePane
): LivePaneCacheSlot['build'] {
  const slot = buildLivePane(paneKey, entry, null)
  setCachedLivePaneSlot(cache, paneKey, slot)
  if (!slot.build) {
    cache.panes.delete(slot.cacheKey)
  }
  cache.deadlines.set(paneKey, slot.build ? slot.decaysAfter : undefined)
  return slot.build
}

function noteEventChanges(
  changes: DirtyPaneChanges,
  paneKey: string,
  previous: readonly ActivityEvent[],
  next: readonly ActivityEvent[]
): void {
  if (sameEventList(previous, next)) {
    return
  }
  changes.eventsChanged = true
  if (changes.replacements && !collectReplacements(changes.replacements, previous, next)) {
    changes.replacements = null
  }
  if (!changes.historyChanged) {
    const working = workingOnlyChange(previous, next)
    if (working) {
      changes.workingByPaneKey.set(paneKey, working)
    } else {
      changes.historyChanged = true
    }
  }
}

/** Rebuilds the dirty panes in the cache and says what that changed. */
function rebuildDirtyPanes(
  cache: ActivityEventBuildCache,
  statuses: BuildActivityEventsArgs['agentStatusByPaneKey'],
  dirtyPaneKeys: ReadonlySet<string>,
  buildLivePane: BuildLivePane
): DirtyPaneChanges {
  const changes: DirtyPaneChanges = {
    rowEntries: [],
    live: [],
    eventsChanged: false,
    replacements: new Map(),
    historyChanged: false,
    workingByPaneKey: new Map(),
    hasAliasedPaneKey: false
  }
  for (const paneKey of dirtyPaneKeys) {
    const entry = statuses.get(paneKey)
    if (!entry) {
      changes.replacements = null
      changes.historyChanged = true
      continue
    }
    const before = cache.live.get(paneKey)?.build
    const after = rebuildPane(cache, paneKey, entry, buildLivePane)
    if (entry.paneKey !== paneKey || (after && after.rowEntry.paneKey !== paneKey)) {
      changes.hasAliasedPaneKey = true
    }
    if (before?.rowEntry !== after?.rowEntry) {
      changes.rowEntries.push([paneKey, after?.rowEntry])
    }
    const live = after?.live ?? null
    if ((before?.live ?? null) !== live) {
      changes.live.push([paneKey, live])
    }
    noteEventChanges(
      changes,
      paneKey,
      before?.events ?? EMPTY_EVENTS,
      after?.events ?? EMPTY_EVENTS
    )
  }
  return changes
}

function replaceWorkingEvents(
  working: readonly ActivityEvent[],
  byPaneKey: ReadonlyMap<string, readonly ActivityEvent[]>
): ActivityEvent[] {
  const result: ActivityEvent[] = []
  let replacedPaneKey: string | null = null
  for (const event of working) {
    const paneKey = event.entry.paneKey
    if (paneKey === replacedPaneKey) {
      continue
    }
    const replacement = byPaneKey.get(paneKey)
    replacedPaneKey = replacement ? paneKey : null
    if (replacement) {
      for (const next of replacement) {
        result.push(next)
      }
    } else {
      result.push(event)
    }
  }
  return result
}

/** Aliased and duplicate pane keys take the full path, so these events need no dedup. */
function capCachedEvents(
  cache: ActivityEventBuildCache,
  statuses: BuildActivityEventsArgs['agentStatusByPaneKey']
): EventLists {
  const events: ActivityEvent[] = []
  for (const paneKey of statuses.keys()) {
    for (const event of cache.live.get(paneKey)?.build?.events ?? EMPTY_EVENTS) {
      events.push(event)
    }
  }
  return capActivityEventsWithHistory(events)
}

/** Takes the cheapest way to the new lists: keep them, swap events in place, redo the working ones, or cap all again. */
function nextEventLists(
  { output: { events, readOverflow }, history, working }: CachedActivityEventsResult,
  changes: DirtyPaneChanges,
  cache: ActivityEventBuildCache,
  statuses: BuildActivityEventsArgs['agentStatusByPaneKey']
): EventLists {
  const { replacements, historyChanged } = changes
  if (!changes.eventsChanged) {
    return { events, readOverflow, history, working }
  }
  if (replacements) {
    return {
      events: replaceEvents(events, replacements),
      // Derived from history only, so a working-only change keeps it.
      readOverflow: historyChanged ? replaceEvents(readOverflow, replacements) : readOverflow,
      history: historyChanged ? replaceEvents(history, replacements) : history,
      working: replaceEvents(working, replacements)
    }
  }
  if (historyChanged) {
    return capCachedEvents(cache, statuses)
  }
  const nextWorking = replaceWorkingEvents(working, changes.workingByPaneKey)
  return {
    events: mergeActivityEventsWithHistory(history, nextWorking),
    readOverflow,
    history,
    working: nextWorking
  }
}

/** Keeps the overflow index while no dirty pane in it gained or lost its live agent. */
function carryOverflowIndex(
  previous: ActivityEventsBuildOutput,
  output: ActivityEventsBuildOutput,
  dirtyPaneKeys: ReadonlySet<string>
): void {
  const index = overflowIndexes.get(previous)
  if (!index || output.readOverflow !== previous.readOverflow) {
    return
  }
  for (const key of dirtyPaneKeys) {
    if (index.has(key) && !(previous.liveAgentByPaneKey[key] && output.liveAgentByPaneKey[key])) {
      return
    }
  }
  overflowIndexes.set(output, index)
}

/** Rebuilds only `dirtyPaneKeys` and patches the cached result without rescanning untouched panes. */
export function applyIncrementalActivityPaneUpdates(params: {
  cache: ActivityEventBuildCache
  previousResult: CachedActivityEventsResult
  args: BuildActivityEventsArgs
  dirtyPaneKeys: ReadonlySet<string>
  buildLivePane: BuildLivePane
}): CachedActivityEventsResult {
  const { cache, previousResult, args, dirtyPaneKeys, buildLivePane } = params
  if (dirtyPaneKeys.size === 0) {
    return previousResult
  }
  const statuses = args.agentStatusByPaneKey
  const changes = rebuildDirtyPanes(cache, statuses, dirtyPaneKeys, buildLivePane)
  if (changes.hasAliasedPaneKey) {
    return assembleFromCachedSlots(cache, args, true)
  }

  const prior = previousResult.output
  const paneEntryByPaneKey = patchPaneEntryRecord(
    prior.paneEntryByPaneKey,
    changes.rowEntries,
    cache,
    statuses
  )
  const liveAgentByPaneKey = patchLiveAgentRecord(
    prior.liveAgentByPaneKey,
    changes.live,
    cache,
    statuses
  )
  const { events, readOverflow, history, working } = nextEventLists(
    previousResult,
    changes,
    cache,
    statuses
  )
  if (
    events === prior.events &&
    readOverflow === prior.readOverflow &&
    liveAgentByPaneKey === prior.liveAgentByPaneKey &&
    paneEntryByPaneKey === prior.paneEntryByPaneKey
  ) {
    return { output: prior, history, working, hasAliasedOrDuplicatePaneKey: false }
  }

  const output = { events, readOverflow, liveAgentByPaneKey, paneEntryByPaneKey }
  if (changes.replacements) {
    refreshes.set(output, {
      previous: new WeakRef(prior),
      keys: dirtyPaneKeys,
      events: changes.replacements
    })
  }
  carryOverflowIndex(prior, output, dirtyPaneKeys)
  return { output, history, working, hasAliasedOrDuplicatePaneKey: false }
}
