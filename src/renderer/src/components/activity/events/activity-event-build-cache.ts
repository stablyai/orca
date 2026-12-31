import { agentStatusAuthorityObservedAt } from '#shared/agent-status/contracts/agent-status-freshness'
import { entryWithRuntimeOrchestration } from '@/store/slices/agent-status/projection/worktree-agent-row-orchestration'
import type {
  AgentStatusEntry,
  AgentStatusOrchestrationContext,
  AgentType
} from '#shared/agent-status/contracts/agent-status-types'
import type { Repo } from '#shared/repository/repo-types'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '#shared/worktree/types'
import type {
  ActivityEvent,
  ActivityLiveAgentSnapshot,
  ActivityLiveAgentState
} from '../threads/activity-thread-types'
import { buildPaneActivityEvents } from './activity-pane-events'
import {
  buildActivityTabContext,
  keepsActivityTabIdentities,
  patchActivityTabIndexes,
  type ActivityTabContext,
  type TabBucketChange
} from './activity-event-builder-context'
import {
  buildActivityTabHostIndex,
  type ActivityTabHostIndex
} from '@/lib/workspace/activity/activity-tab-hosts'
import type { ActivityOwnerCache } from './activity-event-owner-cache'
import type {
  CachedActivityEventsResult,
  LiveBuildSnapshot,
  LivePaneCacheSlot
} from './activity-live-pane-slot-cache'
import { readTabMapChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { BuildActivityEventsArgs } from './activity-event-builder'
import { KeyedDeadlines } from '#shared/collections/keyed-deadlines'

type ActivityTabInputs = Pick<
  BuildActivityEventsArgs,
  'tabsByWorktree' | 'unifiedTabsByWorktree' | 'chatNames'
>

type ActivityTabIndexes = ActivityTabInputs & {
  context: Map<string, ActivityTabContext>
  hosts: ActivityTabHostIndex
  hostsVersion: number
}

type ResolvedActivityTabIndexes = {
  indexes: ActivityTabIndexes
  /** Tabs whose `context` entry changed since the prior cached build; null means any tab may have changed. */
  changedTabIds: ReadonlySet<string> | null
}

const EMPTY_CHANGED_TAB_IDS: ReadonlySet<string> = new Set()

type PaneActivityCacheEntry = {
  source: unknown
  orchestration: AgentStatusOrchestrationContext | undefined
  acknowledgedAt: number
  clearedAt: number
  worktree: Worktree
  repo: Repo | null
  tab: TerminalTab
  events: ActivityEvent[]
  live: ActivityLiveAgentSnapshot | null
  rowEntry: AgentStatusEntry
}

export type PaneBuild = {
  events: ActivityEvent[]
  live: ActivityLiveAgentSnapshot | null
  rowEntry: AgentStatusEntry
}

export type ActivityEventBuildCache = {
  panes: Map<string, PaneActivityCacheEntry>
  tabs?: ActivityTabIndexes
  owners?: ActivityOwnerCache
  ownerGeneration: number
  /** Each accepted status's last outcome and inputs; build is null when it had no tab to attribute. */
  live: Map<string, LivePaneCacheSlot>
  /** Reverse index from parsed tabId to paneKeys in `live`, so single-tab writes skip untouched panes. */
  liveByTabId: Map<string, Set<string>>
  lastLive?: LiveBuildSnapshot
  lastResult?: CachedActivityEventsResult
  deadlines: KeyedDeadlines
}

export function createActivityEventBuildCache(): ActivityEventBuildCache {
  return {
    panes: new Map(),
    ownerGeneration: 0,
    live: new Map(),
    liveByTabId: new Map(),
    deadlines: new KeyedDeadlines()
  }
}

export function resetActivityEventBuildCache(cache: ActivityEventBuildCache): void {
  cache.panes.clear()
  cache.tabs = undefined
  cache.owners = undefined
  cache.live.clear()
  cache.liveByTabId.clear()
  cache.lastLive = undefined
  cache.lastResult = undefined
  cache.deadlines.clear()
}

/** The replaced buckets of an addressed write that kept the workspace set; null when it can't be read so. */
function replacedBuckets<T extends TerminalTab | Tab>(
  next: Record<string, T[]>,
  previous: Record<string, T[]>
): TabBucketChange<T>[] | null {
  const changes = readTabMapChanges(next, previous)
  if (!changes) {
    return []
  }
  if (changes.kind !== 'addressed' || changes.workspaceSetChanged) {
    return null
  }
  const buckets: TabBucketChange<T>[] = []
  for (const worktreeId of changes.workspaceIds) {
    const before = Object.hasOwn(previous, worktreeId) ? previous[worktreeId] : undefined
    const after = Object.hasOwn(next, worktreeId) ? next[worktreeId] : undefined
    if (!before || !after || !keepsActivityTabIdentities({ worktreeId, before, after })) {
      return null
    }
    buckets.push({ worktreeId, before, after })
  }
  return buckets
}

// A title or label write replaces buckets without moving any tab, so only those buckets re-index.
function patchedTabIndexes(
  args: ActivityTabInputs,
  previous: ActivityTabIndexes
): ResolvedActivityTabIndexes | null {
  if (previous.chatNames !== args.chatNames) {
    return null
  }
  const terminal = replacedBuckets(args.tabsByWorktree, previous.tabsByWorktree)
  if (!terminal) {
    return null
  }
  let unified: TabBucketChange<Tab>[] | null
  if (previous.unifiedTabsByWorktree === args.unifiedTabsByWorktree) {
    unified = []
  } else if (previous.unifiedTabsByWorktree && args.unifiedTabsByWorktree) {
    unified = replacedBuckets(args.unifiedTabsByWorktree, previous.unifiedTabsByWorktree)
  } else {
    return null
  }
  if (!unified) {
    return null
  }
  // Only this cache holds the indexes, so patching them in place leaves no reader behind.
  const patched = patchActivityTabIndexes(
    previous.context,
    previous.hosts,
    terminal,
    unified,
    args.chatNames
  )
  if (!patched) {
    return null
  }
  return {
    indexes: {
      ...previous,
      tabsByWorktree: args.tabsByWorktree,
      unifiedTabsByWorktree: args.unifiedTabsByWorktree,
      hostsVersion: previous.hostsVersion + Number(patched.hostsChanged)
    },
    changedTabIds: patched.changedTabIds
  }
}

export function resolveActivityTabIndexes(
  args: ActivityTabInputs,
  cache: ActivityEventBuildCache | undefined
): ResolvedActivityTabIndexes {
  const previous = cache?.tabs
  if (
    previous &&
    previous.tabsByWorktree === args.tabsByWorktree &&
    previous.unifiedTabsByWorktree === args.unifiedTabsByWorktree &&
    previous.chatNames === args.chatNames
  ) {
    return { indexes: previous, changedTabIds: EMPTY_CHANGED_TAB_IDS }
  }
  const patched = previous ? patchedTabIndexes(args, previous) : null
  if (patched) {
    if (cache) {
      cache.tabs = patched.indexes
    }
    return patched
  }
  const sameHosts =
    previous !== undefined && previous.unifiedTabsByWorktree === args.unifiedTabsByWorktree
  const indexes: ActivityTabIndexes = {
    tabsByWorktree: args.tabsByWorktree,
    unifiedTabsByWorktree: args.unifiedTabsByWorktree,
    chatNames: args.chatNames,
    context: buildActivityTabContext(
      args.tabsByWorktree,
      args.unifiedTabsByWorktree,
      args.chatNames
    ),
    hosts: sameHosts ? previous.hosts : buildActivityTabHostIndex(args.unifiedTabsByWorktree),
    hostsVersion: (previous?.hostsVersion ?? 0) + (sameHosts ? 0 : 1)
  }
  if (cache) {
    cache.tabs = indexes
  }
  return { indexes, changedTabIds: null }
}

type PaneBuildRequest = {
  cacheKey: string
  source: unknown
  entry: AgentStatusEntry
  orchestration: AgentStatusOrchestrationContext | undefined
  worktree: Worktree
  repo: Repo | null
  tab: TerminalTab
  agentType: AgentType
  agentAlive: boolean
  acknowledgedAt: number
  clearedAt: number
  migrationUnsupportedPtyId?: string
  liveState: ActivityLiveAgentState | null
}

export function resolvePaneBuild(
  request: PaneBuildRequest,
  cache: ActivityEventBuildCache | undefined,
  seenCacheKeys: Set<string> | null
): PaneBuild {
  seenCacheKeys?.add(request.cacheKey)
  const cached = cache?.panes.get(request.cacheKey)
  const inputsUnchanged =
    cached !== undefined &&
    cached.source === request.source &&
    cached.orchestration === request.orchestration &&
    cached.acknowledgedAt === request.acknowledgedAt &&
    cached.clearedAt === request.clearedAt &&
    cached.worktree === request.worktree &&
    cached.repo === request.repo &&
    cached.tab === request.tab
  const rowEntry = inputsUnchanged
    ? cached.rowEntry
    : entryWithRuntimeOrchestration(
        request.entry,
        request.orchestration ? { [request.entry.paneKey]: request.orchestration } : undefined
      )

  const liveTimestamp = rowEntry.stateStartedAt
  // A live snapshot can create a thread on its own after its history was cleared. A new status
  // or tool update brings it back, but replaying the same evidence on reconnect must not.
  const lastActivity = Math.max(liveTimestamp, agentStatusAuthorityObservedAt(rowEntry))
  const liveState =
    request.clearedAt > 0 && lastActivity <= request.clearedAt ? null : request.liveState
  const liveMatchesCache =
    inputsUnchanged &&
    (liveState === null
      ? cached.live === null
      : cached.live !== null &&
        cached.live.state === liveState &&
        cached.live.timestamp === liveTimestamp)

  if (inputsUnchanged && liveMatchesCache) {
    return { events: cached.events, live: cached.live, rowEntry }
  }

  // The live turn is itself an event, so a live change always rebuilds the pane's events.
  const events = buildPaneActivityEvents({
    entry: rowEntry,
    worktree: request.worktree,
    repo: request.repo,
    tab: request.tab,
    agentType: request.agentType,
    agentAlive: request.agentAlive,
    acknowledgedAt: request.acknowledgedAt,
    clearedAt: request.clearedAt,
    liveState,
    migrationUnsupportedPtyId: request.migrationUnsupportedPtyId
  })
  const live: ActivityLiveAgentSnapshot | null =
    liveState === null
      ? null
      : {
          state: liveState,
          timestamp: liveTimestamp,
          worktree: request.worktree,
          repo: request.repo,
          entry: rowEntry,
          tab: request.tab,
          agentType: request.agentType,
          migrationUnsupportedPtyId: request.migrationUnsupportedPtyId
        }

  cache?.panes.set(request.cacheKey, {
    source: request.source,
    orchestration: request.orchestration,
    acknowledgedAt: request.acknowledgedAt,
    clearedAt: request.clearedAt,
    worktree: request.worktree,
    repo: request.repo,
    tab: request.tab,
    events,
    live,
    rowEntry
  })
  return { events, live, rowEntry }
}
