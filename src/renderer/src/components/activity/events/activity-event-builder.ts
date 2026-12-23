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
import type { ActivityLiveAgentSnapshot } from '../threads/activity-thread-types'
import { capActivityEventsWithHistory } from './activity-event-cap'
import { ActivityEventHistoryIndex } from './activity-event-history-index'
import { hasOwnEntry } from './activity-live-agent-index'
import { resolveActivityTabIndexes } from './activity-tab-index'
import {
  resetActivityEventBuildCache,
  type ActivityEventBuildCache
} from './activity-event-build-cache'
import { resolveActivityOwnerCache } from './activity-event-owner-cache'
import {
  applyIncrementalActivityPaneUpdates,
  collectIncrementalDirtyPaneKeys
} from './activity-event-incremental-pass'
import { createActivityEventCollector } from './activity-event-collector'
import {
  canReuseLivePaneSlot,
  deleteCachedLivePaneSlot,
  diffActivityBuildInputs,
  setCachedLivePaneSlot,
  type ActivityEventsBuildOutput,
  type CachedActivityEventsResult,
  type LiveBuildSnapshot
} from './activity-live-pane-slot-cache'
import { buildLiveActivityPaneSlot, type LivePaneBuildContext } from './activity-live-pane-builder'
import { appendUnsupportedEvents } from './activity-event-builder-sources'
import { resolveActivityEventOwner } from './activity-event-builder-context'
import type { Translate } from '@/i18n/use-translate'
import { hasLoadedChatReadMarkAliases } from '@/store/slices/agent-status/structured-sessions/chat-read-mark-aliases'

const EMPTY_PTY_IDS_BY_TAB_ID: Record<string, string[]> = {}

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
  confirmsWorktreeAbsence?: (worktreeId: string, hostId: ExecutionHostId) => boolean
  /** Every value the worktree resolvers read; without them a cached build cannot reuse any pane. */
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
  const cursor = statuses.projection.paneChanges.cursor()
  if (cache && !cache.lastLive && cache.live.size) {
    // Recover deadlines and partially applied slots after an interrupted build.
    resetActivityEventBuildCache(cache)
  }
  const previousIndex = cache?.historyIndex
  const previousLive = cache?.lastLive
  const previousResult = cache?.lastResult
  if (cache) {
    // Cleared until this build finishes so an interrupted build cannot mislead the next one.
    cache.historyIndex = undefined
    cache.lastLive = undefined
    cache.lastResult = undefined
  }
  const { indexes: tabIndexes, changedTabIds } = resolveActivityTabIndexes(args, cache)
  const { context: tabContext, hosts: tabHostIndex } = tabIndexes
  const owners = resolveActivityOwnerCache(args, cache, t)
  const ownerCache = owners.entries
  const ownerGeneration = owners.generation
  const hasUnsupported = hasOwnEntry(args.migrationUnsupportedByPtyId)
  const representedTabs = args.structuredTabs
    ? structuredTabsByPaneKey(args.structuredTabs)
    : getStructuredAgentSessionTabsByPaneKey(args.unifiedTabsByWorktree)
  const ptyIdsByTabId = args.ptyIdsByTabId ?? EMPTY_PTY_IDS_BY_TAB_ID
  const hasReadMarkAliases = hasLoadedChatReadMarkAliases()

  const diff = diffActivityBuildInputs({
    args,
    previousLive,
    tabContext,
    representedTabs,
    ptyIdsByTabId,
    ownerGeneration,
    hasUnsupported,
    hasReadMarkAliases,
    changedTabIds
  })

  const commitCache = (
    result: CachedActivityEventsResult,
    index?: ActivityEventHistoryIndex
  ): ActivityEventsBuildOutput => {
    if (cache) {
      const nextLive: LiveBuildSnapshot = {
        projection: statuses.projection,
        cursor,
        ownerGeneration,
        representedTabs,
        orchestration: args.runtimeAgentOrchestrationByPaneKey,
        migrationUnsupportedByPtyId: args.migrationUnsupportedByPtyId,
        ptyIdsByTabId,
        acknowledged: args.acknowledgedAgentsByPaneKey,
        cleared: args.activityClearedAtByPaneKey,
        now: args.now
      }
      if (result !== previousResult) {
        cache.deltaHistory.publish(result.affectedThreadPanes ?? null)
      }
      cache.historyIndex = result.hasAliasedOrDuplicatePaneKey ? undefined : index
      cache.lastLive = nextLive
      cache.lastResult = result
    }
    return result.output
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
    cache && previousIndex && previousLive && previousResult
      ? collectIncrementalDirtyPaneKeys(cache, previousLive, previousResult, diff)
      : null
  if (cache && previousIndex && previousResult && incrementalDirty !== null) {
    return commitCache(
      applyIncrementalActivityPaneUpdates({
        cache,
        previousResult,
        index: previousIndex,
        args,
        dirtyPaneKeys: incrementalDirty,
        buildLivePane
      }),
      previousIndex
    )
  }

  const index =
    cache && !hasUnsupported && !statuses.replacementCount && !statuses.refreshKeys.length
      ? new ActivityEventHistoryIndex()
      : undefined
  const collector = createActivityEventCollector()
  const liveAgentByPaneKey: Record<string, ActivityLiveAgentSnapshot> = {}
  // Live entries evict via deleteCachedLivePaneSlot and `!slot.build`; sweep `cache.panes` only when unsupported entries exist or changed.
  const seenCacheKeys =
    cache && (previousLive === undefined || hasUnsupported || !diff.sameMigrationUnsupported)
      ? new Set<string>()
      : null
  let hasAliasedPaneKey = false

  for (const [paneKey, entry] of statuses.entries()) {
    let slot = cache?.live.get(paneKey)
    if (!slot || !canReuseLivePaneSlot(diff, paneKey, entry, slot)) {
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
    index?.set(paneKey, slot.build)
    if (!slot.build) {
      continue
    }
    if (entry.paneKey !== paneKey || slot.build.rowEntry.paneKey !== paneKey) {
      hasAliasedPaneKey = true
    }
    if (slot.build.live) {
      liveAgentByPaneKey[paneKey] = slot.build.live
    }
    collector.push(slot.build.events, slot.build.rowEntry)
  }

  appendUnsupportedEvents({
    args,
    cache,
    seenCacheKeys,
    liveAgentByPaneKey,
    tabContext,
    resolveOwner: (context, entry, terminalPtyId) =>
      resolveActivityEventOwner(args, context, entry, terminalPtyId, tabHostIndex, ownerCache, t),
    pushPaneEvents: collector.push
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
  const capped = capActivityEventsWithHistory(collector.events)
  index?.finishHistory(capped.history)
  return commitCache(
    {
      output: {
        events: capped.events,
        readOverflow: capped.readOverflow,
        liveAgentByPaneKey,
        paneEntryByPaneKey: collector.paneEntryByPaneKey
      },
      hasAliasedOrDuplicatePaneKey: hasAliasedPaneKey || collector.hasDuplicatePaneKey
    },
    index
  )
}
