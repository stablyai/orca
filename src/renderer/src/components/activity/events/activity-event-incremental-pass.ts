import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import { tabHasLivePty } from '../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { ActivityEventBuildCache, PaneBuild } from './activity-event-build-cache'
import type { BuildActivityEventsArgs } from './activity-event-builder'
import type { ActivityEventHistoryIndex } from './activity-event-history-index'
import { patchEventSnapshot } from './activity-event-snapshot'
import { assembleFromCachedSlots } from './activity-event-collector'
import {
  deleteCachedLivePaneSlot,
  setCachedLivePaneSlot,
  type ActivityBuildInputDiff,
  type CachedActivityEventsResult,
  type LiveBuildSnapshot,
  type LivePaneCacheSlot
} from './activity-live-pane-slot-cache'

const EMPTY_KEY_SET: ReadonlySet<string> = new Set()
type DirtyPanes = { dirty: Set<string>; appended: Set<string> }

/** Plain record replacements need a key diff, never a walk of the accepted statuses. */
function addressedRecordKeys(
  next: Record<string, unknown> | undefined,
  previous: Record<string, unknown> | undefined
): ReadonlySet<string> {
  if (next === previous) {
    return EMPTY_KEY_SET
  }
  const changes = next && previous && readRecordChanges(next, previous)
  if (changes?.kind === 'addressed') {
    return changes.keys
  }
  const keys = new Set<string>()
  for (const record of [previous, next]) {
    if (!record) {
      continue
    }
    for (const key in record) {
      if (Object.hasOwn(record, key) && next?.[key] !== previous?.[key]) {
        keys.add(key)
      }
    }
  }
  return keys
}

/** Returns the exact set of dirty pane keys when owners and global inputs hold; null otherwise. */
export function collectIncrementalDirtyPaneKeys(
  cache: ActivityEventBuildCache,
  previousLive: LiveBuildSnapshot,
  previousResult: CachedActivityEventsResult,
  diff: ActivityBuildInputDiff
): DirtyPanes | null {
  const { args } = diff
  const statuses = args.agentStatusByPaneKey
  if (
    previousResult.hasAliasedOrDuplicatePaneKey ||
    !diff.sameProjection ||
    statuses.replacementCount !== 0 ||
    statuses.refreshKeys.length !== 0 ||
    !diff.forwardClock ||
    !diff.sameOwnerGeneration ||
    diff.hasUnsupported ||
    !diff.sameMigrationUnsupported ||
    diff.knownChangedTabIds === null ||
    diff.hasReadMarkAliases
  ) {
    return null
  }
  const statusChanges = statuses.projection.paneChanges.since(previousLive.cursor)
  if (!statusChanges) {
    return null
  }
  const { dirty, appended } = statusChanges
  for (const paneKey of cache.deadlines.takeDue(args.now)) {
    dirty.add(paneKey)
  }
  const markTab = (tabId: string) => {
    for (const paneKey of cache.liveByTabId.get(tabId) ?? EMPTY_KEY_SET) {
      dirty.add(paneKey)
    }
  }
  diff.knownChangedTabIds.forEach(markTab)
  for (const tabId of addressedRecordKeys(diff.ptyIdsByTabId, previousLive.ptyIdsByTabId)) {
    if (
      tabHasLivePty(diff.ptyIdsByTabId, tabId) !== tabHasLivePty(previousLive.ptyIdsByTabId, tabId)
    ) {
      markTab(tabId)
    }
  }
  const markPane = (paneKey: string) => {
    if (cache.live.has(paneKey)) {
      dirty.add(paneKey)
    }
  }
  addressedRecordKeys(args.acknowledgedAgentsByPaneKey, previousLive.acknowledged).forEach(markPane)
  addressedRecordKeys(args.activityClearedAtByPaneKey, previousLive.cleared).forEach(markPane)
  addressedRecordKeys(args.runtimeAgentOrchestrationByPaneKey, previousLive.orchestration).forEach(
    markPane
  )
  if (!diff.sameRepresentedTabs) {
    for (const [key, tab] of previousLive.representedTabs) {
      if (diff.representedTabs.get(key) !== tab) {
        markPane(key)
      }
    }
    for (const key of diff.representedTabs.keys()) {
      if (!previousLive.representedTabs.has(key)) {
        markPane(key)
      }
    }
  }
  // A key may have changed before being reinserted in a later skipped build.
  for (const key of appended) {
    dirty.delete(key)
    dirty.add(key)
  }
  return { dirty, appended }
}

/** Rebuilds only `dirtyPaneKeys` and patches the cached result without rescanning untouched panes. */
export function applyIncrementalActivityPaneUpdates(params: {
  cache: ActivityEventBuildCache
  previousResult: CachedActivityEventsResult
  args: BuildActivityEventsArgs
  index: ActivityEventHistoryIndex
  dirtyPaneKeys: DirtyPanes
  buildLivePane: (
    paneKey: string,
    entry: AgentStatusEntry,
    seenCacheKeys: Set<string> | null
  ) => LivePaneCacheSlot
}): CachedActivityEventsResult {
  const { cache, previousResult, args, dirtyPaneKeys, buildLivePane, index } = params
  const { dirty, appended } = dirtyPaneKeys
  if (!dirty.size) {
    return previousResult
  }
  const updates = new Map<string, PaneBuild | null | undefined>()
  let aliased = false
  for (const key of dirty) {
    const entry = args.agentStatusByPaneKey.get(key)
    if (!entry) {
      if (deleteCachedLivePaneSlot(cache, key)) {
        cache.panes.delete(`live:${key}`)
        cache.deadlines.delete(key)
        updates.set(key, undefined)
      }
      continue
    }
    const slot = buildLivePane(key, entry, null)
    setCachedLivePaneSlot(cache, key, slot)
    if (!slot.build) {
      cache.panes.delete(slot.cacheKey)
    }
    cache.deadlines.set(key, slot.build ? slot.decaysAfter : undefined)
    if (entry.paneKey !== key || (slot.build && slot.build.rowEntry.paneKey !== key)) {
      aliased = true
    }
    updates.set(key, slot.build)
  }
  return aliased
    ? assembleFromCachedSlots(cache, args, true)
    : patchEventSnapshot(index, previousResult, updates, appended)
}
