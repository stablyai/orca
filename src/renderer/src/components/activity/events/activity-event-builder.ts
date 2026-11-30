import type { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import {
  getStructuredAgentSessionTabsByPaneKey,
  structuredTabsByPaneKey,
  type StructuredTab
} from '@/components/native-chat/session/status/structured-agent-session-tabs'
import type {
  AgentStatusEntry,
  AgentStatusOrchestrationContext
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { MigrationUnsupportedPtyEntry } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { StructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { ActivityEvent, ActivityLiveAgentSnapshot } from '../threads/activity-thread-types'
import { capActivityEventsWithHistory } from './activity-event-cap'
import './activity-pane-events'
import {
  resolveActivityTabIndexes,
  type ActivityEventBuildCache
} from './activity-event-build-cache'
import { resolveActivityOwnerCache } from './activity-event-owner-cache'
import {
  applyIncrementalActivityPaneUpdates,
  collectIncrementalDirtyPaneKeys
} from './activity-event-incremental-pass'
import {
  canReuseLivePaneSlot,
  deleteCachedLivePaneSlot,
  setCachedLivePaneSlot,
  type ActivityEventsBuildOutput,
  type LiveBuildSnapshot,
  type LiveSlotReuseContext
} from './activity-live-pane-slot-cache'
import { buildLiveActivityPaneSlot, type LivePaneBuildContext } from './activity-live-pane-builder'
import { appendUnsupportedEvents } from './activity-event-builder-sources'
import { resolveActivityEventOwner } from './activity-event-builder-context'
import type { Translate } from '@/i18n/use-translate'
import { hasLoadedChatReadMarkAliases } from '@/store/slices/agent-status/structured-sessions/chat-read-mark-aliases'

const EMPTY_PTY_IDS_BY_TAB_ID: Record<string, string[]> = {}

function hasOwnEntry(record: Record<string, unknown> | undefined): boolean {
  if (!record) {
    return false
  }
  for (const key in record) {
    if (Object.hasOwn(record, key)) {
      return true
    }
  }
  return false
}

export type BuildActivityEventsArgs = {
  chatNames: StructuredChatTabNames
  agentStatusByPaneKey: AcceptedAgentStatuses
  runtimeAgentOrchestrationByPaneKey?: Record<string, AgentStatusOrchestrationContext>
  migrationUnsupportedByPtyId?: Record<string, MigrationUnsupportedPtyEntry>
  tabsByWorktree: Record<string, TerminalTab[]>
  ptyIdsByTabId?: Record<string, string[]>
  unifiedTabsByWorktree?: Record<string, Tab[]>
  /** Chats from the store's own tab map; reading them from a projected map rebuilds the shared list. */
  structuredTabs?: readonly StructuredTab[]
  worktreeMap: Map<string, Worktree>
  repoMap: Map<string, Repo>
  repos?: readonly Repo[]
  resolveWorktree?: (worktreeId: string, executionHostId?: ExecutionHostId) => Worktree | undefined
  /** Every value resolveWorktree reads; without them a cached build cannot reuse any pane. */
  resolveWorktreeInputs?: readonly unknown[]
  acknowledgedAgentsByPaneKey: Record<string, number>
  /** Per-pane "Clear completed" cutoffs; events stamped at or before the cutoff are hidden. */
  activityClearedAtByPaneKey?: Record<string, number>
  now: number
}

export function buildActivityEvents(
  args: BuildActivityEventsArgs,
  cache?: ActivityEventBuildCache,
  t?: Translate
): ActivityEventsBuildOutput {
  const statuses = args.agentStatusByPaneKey
  const cursor = statuses.projection.changeCursor()
  const rowOwnersRevision = statuses.projection.rowOwnersRevision()
  const previousLive = cache?.lastLive
  const previousResult = cache?.lastResult
  if (cache) {
    // Cleared until this build finishes so an interrupted build cannot mislead the next one.
    cache.lastLive = undefined
    cache.lastResult = undefined
  }
  const { indexes: tabIndexes, changedTabIds } = resolveActivityTabIndexes(args, cache)
  const { context: tabContext, hosts: tabHostIndex } = tabIndexes
  const owners = resolveActivityOwnerCache(args, tabIndexes, cache, t)
  const ownerCache = owners.entries
  const ownerGeneration = owners.generation
  const hasUnsupported = hasOwnEntry(args.migrationUnsupportedByPtyId)
  const representedTabs = args.structuredTabs
    ? structuredTabsByPaneKey(args.structuredTabs)
    : getStructuredAgentSessionTabsByPaneKey(args.unifiedTabsByWorktree)
  const ptyIdsByTabId = args.ptyIdsByTabId ?? EMPTY_PTY_IDS_BY_TAB_ID
  const hasReadMarkAliases = hasLoadedChatReadMarkAliases()

  const sameRepresentedTabs =
    previousLive !== undefined && previousLive.representedTabs === representedTabs
  const sameOrchestration =
    previousLive !== undefined &&
    previousLive.orchestration === args.runtimeAgentOrchestrationByPaneKey
  const samePtyIds = previousLive !== undefined && previousLive.ptyIdsByTabId === ptyIdsByTabId
  const sameAck =
    previousLive !== undefined && previousLive.acknowledged === args.acknowledgedAgentsByPaneKey
  const sameCleared =
    previousLive !== undefined &&
    previousLive.cleared === args.activityClearedAtByPaneKey &&
    !hasReadMarkAliases
  const knownChangedTabIds = previousLive !== undefined ? changedTabIds : null
  const sameTabs =
    previousLive !== undefined &&
    ((previousLive.tabsByWorktree === args.tabsByWorktree &&
      previousLive.unifiedTabsByWorktree === args.unifiedTabsByWorktree &&
      previousLive.chatNames === args.chatNames) ||
      (knownChangedTabIds !== null && knownChangedTabIds.size === 0))
  const forwardClock = previousLive !== undefined && args.now >= previousLive.now

  const commitCache = (
    output: ActivityEventsBuildOutput,
    history: ActivityEvent[],
    working: ActivityEvent[]
  ): ActivityEventsBuildOutput => {
    if (cache) {
      const nextLive: LiveBuildSnapshot = {
        projection: statuses.projection,
        cursor,
        rowOwnersRevision,
        ownerGeneration,
        representedTabs,
        orchestration: args.runtimeAgentOrchestrationByPaneKey,
        migrationUnsupportedByPtyId: args.migrationUnsupportedByPtyId,
        ptyIdsByTabId,
        acknowledged: args.acknowledgedAgentsByPaneKey,
        cleared: args.activityClearedAtByPaneKey,
        tabsByWorktree: args.tabsByWorktree,
        unifiedTabsByWorktree: args.unifiedTabsByWorktree,
        chatNames: args.chatNames,
        now: args.now
      }
      cache.lastLive = nextLive
      cache.lastResult = { output, history, working }
    }
    return output
  }

  const paneBuildCtx: LivePaneBuildContext = {
    args,
    cache,
    tabContext,
    tabHostIndex,
    ownerCache,
    ownerGeneration,
    representedTabs,
    ptyIdsByTabId,
    t
  }
  const buildLivePane = (
    paneKey: string,
    entry: AgentStatusEntry,
    seenCacheKeys: Set<string> | null
  ) => buildLiveActivityPaneSlot(paneBuildCtx, paneKey, entry, seenCacheKeys)

  const incrementalDirty =
    cache && previousLive && previousResult
      ? collectIncrementalDirtyPaneKeys({
          cache,
          previousLive,
          args,
          ptyIdsByTabId,
          rowOwnersRevision,
          ownerGeneration,
          sameRepresentedTabs,
          sameOrchestration,
          hasUnsupported,
          hasReadMarkAliases,
          knownChangedTabIds,
          forwardClock
        })
      : null
  if (cache && previousResult && incrementalDirty !== null) {
    const updated = applyIncrementalActivityPaneUpdates({
      cache,
      previousResult,
      args,
      dirtyPaneKeys: incrementalDirty,
      buildLivePane
    })
    return commitCache(updated.output, updated.history, updated.working)
  }

  const events: ActivityEvent[] = []
  const paneEntryByPaneKey: Record<string, AgentStatusEntry> = {}
  let seenEventIds: Set<string> | null = null
  const liveAgentByPaneKey: Record<string, ActivityLiveAgentSnapshot> = {}
  // Live entries evict via deleteCachedLivePaneSlot and `!slot.build`; sweep `cache.panes` only when unsupported entries exist or changed.
  const seenCacheKeys =
    cache &&
    (previousLive === undefined ||
      hasUnsupported ||
      previousLive.migrationUnsupportedByPtyId !== args.migrationUnsupportedByPtyId)
      ? new Set<string>()
      : null
  const reuseCtx: LiveSlotReuseContext = {
    args,
    tabContext,
    representedTabs,
    ptyIdsByTabId,
    ownerGeneration,
    sameRepresentedTabs,
    sameOrchestration,
    samePtyIds,
    sameAck,
    sameCleared,
    sameTabs,
    knownChangedTabIds,
    forwardClock
  }

  const pushPaneEvents = (paneEvents: ActivityEvent[], rowEntry: AgentStatusEntry): void => {
    if (paneEntryByPaneKey[rowEntry.paneKey] === undefined) {
      paneEntryByPaneKey[rowEntry.paneKey] = rowEntry
    } else {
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

  for (const [paneKey, entry] of statuses.entries()) {
    let slot = cache?.live.get(paneKey)
    if (!slot || !canReuseLivePaneSlot(reuseCtx, paneKey, entry, slot)) {
      slot = buildLivePane(paneKey, entry, seenCacheKeys)
      if (cache) {
        setCachedLivePaneSlot(cache, paneKey, slot)
        if (!slot.build) {
          cache.panes.delete(slot.cacheKey)
        }
        cache.deadlines.set(paneKey, slot.build ? slot.decaysAfter : undefined)
      }
    } else if (slot.build) {
      seenCacheKeys?.add(slot.cacheKey)
    }
    if (!slot.build) {
      continue
    }
    if (slot.build.live) {
      liveAgentByPaneKey[paneKey] = slot.build.live
    }
    pushPaneEvents(slot.build.events, slot.build.rowEntry)
  }

  appendUnsupportedEvents({
    args,
    cache,
    seenCacheKeys,
    liveAgentByPaneKey,
    tabContext,
    resolveOwner: (context, entry, terminalPtyId) =>
      resolveActivityEventOwner(args, context, entry, terminalPtyId, tabHostIndex, ownerCache, t),
    pushPaneEvents
  })

  if (cache && cache.live.size !== statuses.size) {
    for (const key of cache.live.keys()) {
      if (!statuses.has(key) && deleteCachedLivePaneSlot(cache, key)) {
        cache.panes.delete(`live:${key}`)
        cache.deadlines.delete(key)
      }
    }
  }
  if (cache && seenCacheKeys) {
    for (const cacheKey of cache.panes.keys()) {
      if (!seenCacheKeys.has(cacheKey)) {
        cache.panes.delete(cacheKey)
      }
    }
  }
  const capped = capActivityEventsWithHistory(events)
  return commitCache(
    { events: capped.events, liveAgentByPaneKey, paneEntryByPaneKey },
    capped.history,
    capped.working
  )
}
