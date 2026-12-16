import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { ActivityEvent, ActivityLiveAgentSnapshot } from '../threads/activity-thread-types'
import type { ActivityEventBuildCache } from './activity-event-build-cache'
import type { BuildActivityEventsArgs } from './activity-event-builder'
import { capActivityEventsWithHistory } from './activity-event-cap'
import type { CachedActivityEventsResult } from './activity-live-pane-slot-cache'

export type ActivityEventCollector = {
  events: ActivityEvent[]
  paneEntryByPaneKey: Record<string, AgentStatusEntry>
  hasDuplicatePaneKey: boolean
  push: (paneEvents: ActivityEvent[], rowEntry: AgentStatusEntry) => void
}

/** Collects pane events with first-source `rowEntry.paneKey` ownership and global event-ID dedup. */
export function createActivityEventCollector(): ActivityEventCollector {
  const events: ActivityEvent[] = []
  const paneEntryByPaneKey: Record<string, AgentStatusEntry> = {}
  let seenEventIds: Set<string> | null = null
  let hasDuplicatePaneKey = false
  return {
    events,
    paneEntryByPaneKey,
    get hasDuplicatePaneKey(): boolean {
      return hasDuplicatePaneKey
    },
    push(paneEvents: ActivityEvent[], rowEntry: AgentStatusEntry): void {
      // Preserve globally unique event IDs with first-source precedence. IDs embed the pane key,
      // so only a second source for an already listed pane can repeat one.
      if (paneEntryByPaneKey[rowEntry.paneKey] === undefined) {
        paneEntryByPaneKey[rowEntry.paneKey] = rowEntry
      } else {
        hasDuplicatePaneKey = true
        seenEventIds ??= new Set(events.map((event) => event.id))
      }
      for (const event of paneEvents) {
        if (seenEventIds) {
          if (seenEventIds.has(event.id)) {
            continue
          }
          seenEventIds.add(event.id)
        }
        events.push(event)
      }
    }
  }
}

export function assembleFromCachedSlots(
  cache: ActivityEventBuildCache,
  args: BuildActivityEventsArgs,
  hasAliasedPaneKey: boolean
): CachedActivityEventsResult {
  const collector = createActivityEventCollector()
  const liveAgentByPaneKey: Record<string, ActivityLiveAgentSnapshot> = {}
  for (const paneKey of args.agentStatusByPaneKey.keys()) {
    const build = cache.live.get(paneKey)?.build
    if (!build) {
      continue
    }
    if (build.live) {
      liveAgentByPaneKey[paneKey] = build.live
    }
    collector.push(build.events, build.rowEntry)
  }
  const capped = capActivityEventsWithHistory(collector.events)
  return {
    output: {
      events: capped.events,
      readOverflow: capped.readOverflow,
      liveAgentByPaneKey,
      paneEntryByPaneKey: collector.paneEntryByPaneKey
    },
    history: capped.history,
    working: capped.working,
    hasAliasedOrDuplicatePaneKey: hasAliasedPaneKey || collector.hasDuplicatePaneKey
  }
}

/** Patch `paneEntryByPaneKey` while preserving `statuses.keys()` insertion order when a key is added. */
export function patchPaneEntryRecord(
  previous: Record<string, AgentStatusEntry>,
  updates: readonly [string, AgentStatusEntry | undefined][],
  cache: ActivityEventBuildCache,
  statuses: BuildActivityEventsArgs['agentStatusByPaneKey']
): Record<string, AgentStatusEntry> {
  if (updates.length === 0) {
    return previous
  }
  const keyAdded = updates.some(
    ([paneKey, rowEntry]) => rowEntry !== undefined && !Object.hasOwn(previous, paneKey)
  )
  if (keyAdded) {
    const rebuilt: Record<string, AgentStatusEntry> = {}
    for (const key of statuses.keys()) {
      const rowEntry = cache.live.get(key)?.build?.rowEntry
      if (rowEntry && rebuilt[rowEntry.paneKey] === undefined) {
        rebuilt[rowEntry.paneKey] = rowEntry
      }
    }
    return rebuilt
  }
  const next = { ...previous }
  for (const [paneKey, rowEntry] of updates) {
    if (rowEntry === undefined) {
      delete next[paneKey]
    } else {
      next[rowEntry.paneKey] = rowEntry
    }
  }
  return next
}

/** Patch `liveAgentByPaneKey` while preserving `statuses.keys()` order (read by `buildAgentPaneThreads` on timestamp ties). */
export function patchLiveAgentRecord(
  previous: Record<string, ActivityLiveAgentSnapshot>,
  updates: readonly [string, ActivityLiveAgentSnapshot | null][],
  cache: ActivityEventBuildCache,
  statuses: BuildActivityEventsArgs['agentStatusByPaneKey']
): Record<string, ActivityLiveAgentSnapshot> {
  if (updates.length === 0) {
    return previous
  }
  const keyAdded = updates.some(
    ([paneKey, live]) => live !== null && !Object.hasOwn(previous, paneKey)
  )
  if (keyAdded) {
    const rebuilt: Record<string, ActivityLiveAgentSnapshot> = {}
    for (const key of statuses.keys()) {
      const live = cache.live.get(key)?.build?.live
      if (live) {
        rebuilt[key] = live
      }
    }
    return rebuilt
  }
  const next = { ...previous }
  for (const [paneKey, live] of updates) {
    if (live === null) {
      delete next[paneKey]
    } else {
      next[paneKey] = live
    }
  }
  return next
}
