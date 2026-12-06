import type { StructuredTab } from '@/components/native-chat/session/status/structured-agent-session-tabs'
import { readWebChatMark } from '@/store/slices/agent-status/structured-sessions/chat-read-mark-aliases'
import type { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type {
  AgentStatusEntry,
  AgentStatusOrchestrationContext
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import { tabHasLivePty } from '../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type {
  ActivityEvent,
  ActivityLiveAgentSnapshot,
  ActivityLiveAgentState
} from '../threads/activity-thread-types'
import type { PaneBuild } from './activity-event-build-cache'
import type { BuildActivityEventsArgs } from './activity-event-builder'
import type { ActivityTabContext } from './activity-event-builder-context'
import { activityLiveAgentState } from './activity-event-state'

export type LivePaneCacheSlot = {
  cacheKey: string
  entry: AgentStatusEntry
  representedTab: StructuredTab | undefined
  isChatPane: boolean
  parsedTabId: string | null
  fromTabContext: boolean
  hasRowWorktree: boolean
  contextWorktreeId: string | null
  tab: TerminalTab | null
  ownerGeneration: number
  orchestration: AgentStatusOrchestrationContext | undefined
  hasLivePty: boolean
  acknowledgedAt: number
  clearedAt: number
  liveState: ActivityLiveAgentState | null
  decaysAfter: number | undefined
  build: PaneBuild | null
}

export type LiveBuildSnapshot = {
  projection: AcceptedAgentStatuses['projection']
  cursor: number
  rowOwnersRevision: number
  ownerGeneration: number
  representedTabs: ReadonlyMap<string, StructuredTab>
  orchestration: BuildActivityEventsArgs['runtimeAgentOrchestrationByPaneKey']
  migrationUnsupportedByPtyId: BuildActivityEventsArgs['migrationUnsupportedByPtyId']
  ptyIdsByTabId: BuildActivityEventsArgs['ptyIdsByTabId']
  acknowledged: BuildActivityEventsArgs['acknowledgedAgentsByPaneKey']
  cleared: BuildActivityEventsArgs['activityClearedAtByPaneKey']
  tabsByWorktree: BuildActivityEventsArgs['tabsByWorktree']
  unifiedTabsByWorktree: BuildActivityEventsArgs['unifiedTabsByWorktree']
  chatNames: BuildActivityEventsArgs['chatNames']
  now: number
}

export type ActivityEventsBuildOutput = {
  events: ActivityEvent[]
  /** Read pane heads the budget left out of `events`; see `CappedActivityEvents`. */
  readOverflow: ActivityEvent[]
  liveAgentByPaneKey: Record<string, ActivityLiveAgentSnapshot>
  paneEntryByPaneKey: Record<string, AgentStatusEntry>
}

export type CachedActivityEventsResult = {
  output: ActivityEventsBuildOutput
  history: ActivityEvent[]
  working: ActivityEvent[]
  /** True if any status key differed from `entry.paneKey` or collided, forcing full dedup assembly. */
  hasAliasedOrDuplicatePaneKey: boolean
}

export type LiveSlotIndexHost = {
  live: Map<string, LivePaneCacheSlot>
  liveByTabId: Map<string, Set<string>>
}

export function setCachedLivePaneSlot(
  cache: LiveSlotIndexHost,
  paneKey: string,
  slot: LivePaneCacheSlot
): void {
  const previous = cache.live.get(paneKey)
  if (previous && previous.parsedTabId !== slot.parsedTabId && previous.parsedTabId !== null) {
    const bucket = cache.liveByTabId.get(previous.parsedTabId)
    if (bucket?.delete(paneKey) && bucket.size === 0) {
      cache.liveByTabId.delete(previous.parsedTabId)
    }
  }
  if (slot.parsedTabId !== null && previous?.parsedTabId !== slot.parsedTabId) {
    let bucket = cache.liveByTabId.get(slot.parsedTabId)
    if (!bucket) {
      bucket = new Set()
      cache.liveByTabId.set(slot.parsedTabId, bucket)
    }
    bucket.add(paneKey)
  }
  cache.live.set(paneKey, slot)
}

export function deleteCachedLivePaneSlot(cache: LiveSlotIndexHost, paneKey: string): boolean {
  const previous = cache.live.get(paneKey)
  if (!previous) {
    return false
  }
  if (previous.parsedTabId !== null) {
    const bucket = cache.liveByTabId.get(previous.parsedTabId)
    if (bucket?.delete(paneKey) && bucket.size === 0) {
      cache.liveByTabId.delete(previous.parsedTabId)
    }
  }
  return cache.live.delete(paneKey)
}

/** Shared input comparison used by both incremental dirty collection and per-slot reuse so they cannot drift. */
export type ActivityBuildInputDiff = {
  args: BuildActivityEventsArgs
  tabContext: Map<string, ActivityTabContext>
  representedTabs: ReadonlyMap<string, StructuredTab>
  ptyIdsByTabId: Record<string, string[]>
  rowOwnersRevision: number
  ownerGeneration: number
  hasUnsupported: boolean
  hasReadMarkAliases: boolean
  knownChangedTabIds: ReadonlySet<string> | null
  sameProjection: boolean
  sameRowOwnersRevision: boolean
  sameOwnerGeneration: boolean
  sameRepresentedTabs: boolean
  sameOrchestration: boolean
  sameMigrationUnsupported: boolean
  samePtyIds: boolean
  sameAck: boolean
  sameCleared: boolean
  sameTabs: boolean
  forwardClock: boolean
}

export function diffActivityBuildInputs(params: {
  args: BuildActivityEventsArgs
  previousLive: LiveBuildSnapshot | undefined
  tabContext: Map<string, ActivityTabContext>
  representedTabs: ReadonlyMap<string, StructuredTab>
  ptyIdsByTabId: Record<string, string[]>
  rowOwnersRevision: number
  ownerGeneration: number
  hasUnsupported: boolean
  hasReadMarkAliases: boolean
  changedTabIds: ReadonlySet<string> | null
}): ActivityBuildInputDiff {
  const { args, previousLive } = params
  const knownChangedTabIds = previousLive !== undefined ? params.changedTabIds : null
  return {
    args,
    tabContext: params.tabContext,
    representedTabs: params.representedTabs,
    ptyIdsByTabId: params.ptyIdsByTabId,
    rowOwnersRevision: params.rowOwnersRevision,
    ownerGeneration: params.ownerGeneration,
    hasUnsupported: params.hasUnsupported,
    hasReadMarkAliases: params.hasReadMarkAliases,
    knownChangedTabIds,
    sameProjection:
      previousLive !== undefined &&
      previousLive.projection === args.agentStatusByPaneKey.projection,
    sameRowOwnersRevision:
      previousLive !== undefined && previousLive.rowOwnersRevision === params.rowOwnersRevision,
    sameOwnerGeneration:
      previousLive !== undefined && previousLive.ownerGeneration === params.ownerGeneration,
    sameRepresentedTabs:
      previousLive !== undefined && previousLive.representedTabs === params.representedTabs,
    sameOrchestration:
      previousLive !== undefined &&
      previousLive.orchestration === args.runtimeAgentOrchestrationByPaneKey,
    sameMigrationUnsupported:
      previousLive !== undefined &&
      previousLive.migrationUnsupportedByPtyId === args.migrationUnsupportedByPtyId,
    samePtyIds: previousLive !== undefined && previousLive.ptyIdsByTabId === params.ptyIdsByTabId,
    sameAck:
      previousLive !== undefined && previousLive.acknowledged === args.acknowledgedAgentsByPaneKey,
    sameCleared:
      previousLive !== undefined &&
      previousLive.cleared === args.activityClearedAtByPaneKey &&
      !params.hasReadMarkAliases,
    sameTabs:
      previousLive !== undefined &&
      ((previousLive.tabsByWorktree === args.tabsByWorktree &&
        previousLive.unifiedTabsByWorktree === args.unifiedTabsByWorktree &&
        previousLive.chatNames === args.chatNames) ||
        (knownChangedTabIds !== null && knownChangedTabIds.size === 0)),
    forwardClock: previousLive !== undefined && args.now >= previousLive.now
  }
}

/** True when every input `buildLiveActivityPaneSlot` reads for `paneKey` matches `slot`, skipping owner and event rebuilds. */
export function canReuseLivePaneSlot(
  diff: ActivityBuildInputDiff,
  paneKey: string,
  entry: AgentStatusEntry,
  slot: LivePaneCacheSlot
): boolean {
  const { args } = diff
  if (slot.entry !== entry) {
    return false
  }
  const representedTab = diff.sameRepresentedTabs
    ? slot.representedTab
    : diff.representedTabs.get(paneKey)
  if (slot.representedTab !== representedTab) {
    return false
  }
  if (slot.parsedTabId === null) {
    return true
  }
  const needsDoneRowWorktree = entry.state === 'done' && !representedTab && slot.isChatPane
  let hasRowWorktree: boolean | undefined
  if (needsDoneRowWorktree) {
    hasRowWorktree = Boolean(args.agentStatusByPaneKey.projection.rowWorktree(paneKey))
    if (hasRowWorktree !== slot.hasRowWorktree) {
      return false
    }
    if (!hasRowWorktree) {
      return true
    }
  }
  if (
    !(
      slot.fromTabContext &&
      (diff.sameTabs ||
        (diff.knownChangedTabIds !== null && !diff.knownChangedTabIds.has(slot.parsedTabId)))
    )
  ) {
    const contextFromTab = diff.tabContext.get(slot.parsedTabId)
    if (contextFromTab) {
      if (
        !slot.fromTabContext ||
        slot.contextWorktreeId !== contextFromTab.worktreeId ||
        slot.tab !== contextFromTab.tab
      ) {
        return false
      }
    } else {
      if (slot.fromTabContext) {
        return false
      }
      hasRowWorktree ??= Boolean(args.agentStatusByPaneKey.projection.rowWorktree(paneKey))
      if (hasRowWorktree !== slot.hasRowWorktree) {
        return false
      }
      if (slot.tab === null) {
        return true
      }
    }
  }
  if (slot.tab === null || slot.ownerGeneration !== diff.ownerGeneration) {
    return false
  }
  if (
    !diff.sameOrchestration &&
    args.runtimeAgentOrchestrationByPaneKey?.[paneKey] !== slot.orchestration
  ) {
    return false
  }
  const hasLivePty = diff.samePtyIds
    ? slot.hasLivePty
    : tabHasLivePty(diff.ptyIdsByTabId, slot.tab.id)
  if (hasLivePty !== slot.hasLivePty) {
    return false
  }
  if (!diff.sameAck && (args.acknowledgedAgentsByPaneKey[paneKey] ?? 0) !== slot.acknowledgedAt) {
    return false
  }
  if (
    !diff.sameCleared &&
    (readWebChatMark(args, 'activityClearedAtByPaneKey', paneKey) ?? 0) !== slot.clearedAt
  ) {
    return false
  }
  if (
    !(diff.forwardClock && (slot.decaysAfter === undefined || args.now <= slot.decaysAfter)) &&
    activityLiveAgentState(entry, args.now, hasLivePty) !== slot.liveState
  ) {
    return false
  }
  return true
}
