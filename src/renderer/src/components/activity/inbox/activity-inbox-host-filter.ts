// Host visibility for the Activity inbox and its rail dot: bot rows follow Bots → Hosts,
// workspace rows follow Projects → Hosts, and shared bots stay visible like in the Bots sidebar.
import { useMemo } from 'react'
import { recomputeOn } from '@/lib/recompute-on'
import { botRefKey } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import {
  isSharedBotHost,
  useSharedBotHosts
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Bot } from '../../../../../shared/bot-types'
import { botSidebarHostShown } from '../../../../../shared/bots/bot-sidebar-host-filter'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  getWorktreeExecutionHostId,
  type ExecutionHostId,
  type ExecutionHostScope
} from '../../../../../shared/execution-host/execution-host'
import { getVisibleSidebarHostIdSet } from '../../../../../shared/sidebar-list/hosts/host-filtering'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import {
  agentEntriesOf,
  type AgentEntry,
  type AgentEntryCache
} from './activity-inbox-agent-entries'
import { botOfWorkspace } from './activity-inbox-bot-workspace'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import type { HostAccessRequest } from '@/lib/bot-access-requests'
import type { ActivityInboxBotSources } from './ActivityInboxBotRows'
import { withOpenedEntry } from './activity-inbox-opened'
import { buildBotItemEntries, type BotItemsByBot } from './activity-inbox-bot-item-reads'
import type { BotItemActivityMarks } from './activity-inbox-bot-item-marks'

export type ActivityInboxHostScopeInput = {
  botsVisibleHostIds?: readonly ExecutionHostId[] | null
  visibleWorkspaceHostIds?: readonly ExecutionHostId[] | null
  workspaceHostScope?: ExecutionHostScope | null
  isSharedBotHost?: (hostId: ExecutionHostId) => boolean
}

export type ResolvedActivityInboxHostScope = {
  botsVisibleHostIds: readonly ExecutionHostId[] | null
  visibleWorkspaceHostIdSet: ReadonlySet<ExecutionHostId> | null
  isSharedBotHost: (hostId: ExecutionHostId) => boolean
}

export function resolveActivityInboxHostScope({
  botsVisibleHostIds,
  visibleWorkspaceHostIds,
  workspaceHostScope,
  isSharedBotHost: isShared = isSharedBotHost
}: ActivityInboxHostScopeInput): ResolvedActivityInboxHostScope {
  return {
    botsVisibleHostIds: botsVisibleHostIds ?? null,
    visibleWorkspaceHostIdSet: getVisibleSidebarHostIdSet(
      visibleWorkspaceHostIds ?? null,
      workspaceHostScope ?? ALL_EXECUTION_HOSTS_SCOPE
    ),
    isSharedBotHost: isShared
  }
}

export function hasActivityInboxHostFilter(scope: ResolvedActivityInboxHostScope): boolean {
  return scope.botsVisibleHostIds !== null || scope.visibleWorkspaceHostIdSet !== null
}

/** Reactive sidebar host scope for ActivityInbox and its rail dot. */
export function useActivityInboxHostScope(): ResolvedActivityInboxHostScope {
  const botsVisibleHostIds = useAppStoreKey('botsVisibleHostIds')
  const visibleWorkspaceHostIds = useAppStoreKey('visibleWorkspaceHostIds')
  const workspaceHostScope = useAppStoreKey('workspaceHostScope')
  const sharedBotHosts = useSharedBotHosts()
  return useMemo(
    () =>
      recomputeOn([sharedBotHosts], () =>
        resolveActivityInboxHostScope({
          botsVisibleHostIds,
          visibleWorkspaceHostIds,
          workspaceHostScope
        })
      ),
    [botsVisibleHostIds, visibleWorkspaceHostIds, workspaceHostScope, sharedBotHosts]
  )
}

/** Whether an inbox entry's host is visible under the sidebar's host filters. */
export function isActivityInboxEntryHostVisible(
  entry: ActivityInboxEntry,
  scope: ResolvedActivityInboxHostScope
): boolean {
  switch (entry.kind) {
    case 'item':
      return botSidebarHostShown(entry.bot.hostId, scope.botsVisibleHostIds, scope.isSharedBotHost)
    case 'access':
      return botSidebarHostShown(
        entry.request.hostId,
        scope.botsVisibleHostIds,
        scope.isSharedBotHost
      )
    case 'agent':
      if (entry.bot !== null) {
        return botSidebarHostShown(
          entry.bot.hostId,
          scope.botsVisibleHostIds,
          scope.isSharedBotHost
        )
      }
      if (scope.visibleWorkspaceHostIdSet === null) {
        return true
      }
      return scope.visibleWorkspaceHostIdSet.has(
        getWorktreeExecutionHostId(entry.thread.worktree, entry.thread.repo ?? undefined)
      )
  }
}

/** Preserves array identity when no host filter excludes any entry. */
export function filterActivityInboxAgentEntriesByHost(
  entries: AgentEntry[],
  scope: ResolvedActivityInboxHostScope
): AgentEntry[] {
  if (!hasActivityInboxHostFilter(scope)) {
    return entries
  }
  const filtered = entries.filter((entry) => isActivityInboxEntryHostVisible(entry, scope))
  return filtered.length === entries.length ? entries : filtered
}

/** Keeps only hidden unread bot turns on visible bot hosts so Mark all read skips excluded hosts. */
export function filterHiddenUnreadBotThreadsByHost(
  threads: AgentPaneThread[],
  bots: readonly Bot[],
  scope: ResolvedActivityInboxHostScope,
  state: AppState = useAppStore.getState()
): AgentPaneThread[] {
  if (scope.botsVisibleHostIds === null) {
    return threads
  }
  const filtered = threads.filter((thread) => {
    // Resolve the owning bot first so teammate-shared workspaces with a synthetic view hostId keep shared exemption.
    const bot =
      botOfWorkspace(state, bots, thread.worktree) ?? findBotByWorkspace(bots, thread.worktree.id)
    const hostId =
      bot?.hostId ?? getWorktreeExecutionHostId(thread.worktree, thread.repo ?? undefined)
    return botSidebarHostShown(hostId, scope.botsVisibleHostIds, scope.isSharedBotHost)
  })
  return filtered.length === threads.length ? threads : filtered
}

/** Filters `agentEntriesOf` output by the active sidebar host scope without losing identity when unchanged. */
export function filterActivityInboxAgentResultByHost(
  result: { entries: AgentEntry[]; hiddenUnread: AgentPaneThread[] },
  bots: readonly Bot[],
  scope: ResolvedActivityInboxHostScope
): { entries: AgentEntry[]; hiddenUnread: AgentPaneThread[] } {
  if (!hasActivityInboxHostFilter(scope)) {
    return result
  }
  const entries = filterActivityInboxAgentEntriesByHost(result.entries, scope)
  const hiddenUnread = filterHiddenUnreadBotThreadsByHost(result.hiddenUnread, bots, scope)
  return entries === result.entries && hiddenUnread === result.hiddenUnread
    ? result
    : { entries, hiddenUnread }
}

/** Combines visible agent rows, bot Needs-you items, access requests, and a still-visible opened row. */
export function buildActivityInboxEntries({
  agentEntries,
  itemsByBot,
  countedBotsByKey,
  itemMarks,
  requests,
  bots,
  opened,
  openedKey,
  allThreads,
  hostScope,
  state = useAppStore.getState()
}: {
  agentEntries: readonly AgentEntry[]
  itemsByBot: BotItemsByBot
  countedBotsByKey: ReadonlyMap<string, Bot>
  itemMarks: BotItemActivityMarks
  requests: readonly HostAccessRequest[]
  bots: readonly Bot[]
  opened: ActivityInboxEntry | null
  openedKey: string | null
  allThreads: readonly AgentPaneThread[]
  hostScope: ResolvedActivityInboxHostScope
  state?: AppState
}): ActivityInboxEntry[] {
  const all: ActivityInboxEntry[] = [
    ...agentEntries,
    ...buildBotItemEntries(itemsByBot, countedBotsByKey, itemMarks, openedKey)
  ]
  for (const request of requests) {
    all.push({
      kind: 'access',
      key: `access:${request.hostId}:${request.requestId}`,
      at: request.createdAt,
      request,
      bot: bots.find((bot) => bot.id === request.botId && bot.hostId === request.hostId) ?? null
    })
  }
  const botOfThread = (thread: AgentPaneThread): Bot | null =>
    botOfWorkspace(state, bots, thread.worktree)
  // Re-check host visibility after withOpenedEntry refreshes bot ownership and live thread state.
  const withOpened = withOpenedEntry(all, opened, allThreads, botOfThread)
  if (withOpened.length > all.length) {
    const kept = withOpened.at(-1)
    if (kept && !isActivityInboxEntryHostVisible(kept, hostScope)) {
      return all
    }
  }
  return withOpened
}

/** Applies sidebar host filters to inbox agent rows, bot items, and access requests. */
export function useHostFilteredActivityInboxEntries({
  allThreads,
  bots,
  agentEntryCache,
  sources,
  itemsByBot,
  itemMarks,
  seenVersion,
  opened,
  openedKey
}: {
  allThreads: readonly AgentPaneThread[]
  bots: readonly Bot[]
  agentEntryCache: AgentEntryCache
  sources: ActivityInboxBotSources
  itemsByBot: BotItemsByBot
  itemMarks: BotItemActivityMarks
  seenVersion: number
  opened: ActivityInboxEntry | null
  openedKey: string | null
}) {
  const hostScope = useActivityInboxHostScope()
  const { entries: agentEntries, hiddenUnread } = useMemo(
    () =>
      filterActivityInboxAgentResultByHost(
        agentEntriesOf(allThreads, bots, agentEntryCache),
        bots,
        hostScope
      ),
    [allThreads, bots, agentEntryCache, hostScope]
  )
  const countedBotsByKey = useMemo(
    () => new Map(sources.bots.map(({ bot }) => [botRefKey(bot), bot])),
    [sources.bots]
  )
  const entries = useMemo(
    () =>
      recomputeOn([seenVersion], () =>
        buildActivityInboxEntries({
          agentEntries,
          itemsByBot,
          countedBotsByKey,
          itemMarks,
          requests: sources.requests,
          bots,
          opened,
          openedKey,
          allThreads,
          hostScope
        })
      ),
    [
      agentEntries,
      itemsByBot,
      countedBotsByKey,
      itemMarks,
      seenVersion,
      sources.requests,
      bots,
      opened,
      openedKey,
      allThreads,
      hostScope
    ]
  )
  return { agentEntries, hiddenUnread, countedBotsByKey, entries }
}

export {
  isActivityInboxWorktreeIdHostVisible,
  resolveActivityPaneExecutionHostId
} from './activity-inbox-pane-host'
