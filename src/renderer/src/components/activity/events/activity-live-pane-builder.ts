import { findIndexedRepoOwner } from '@/lib/workspace/ownership/repo-owner-index'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import type { StructuredTab } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import type { Translate } from '@/i18n/use-translate'
import { readWebChatMark } from '@/store/slices/agent-status/structured-sessions/chat-read-mark-aliases'
import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type {
  AgentStatusEntry,
  AgentStatusOrchestrationContext
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import { hasUnsettledOrchestrationDispatch } from '#shared/agent-status/contracts/agent-status-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { parseAgentStatusPaneIdentity } from '../../../../../shared/agent-status/identity/agent-status-worktree-attribution'
import { agentRowStateDecaysAfter } from '../../../../../shared/agent-status/presentation/agent-row-decay-state'
import { tabHasLivePty } from '../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import { resolvePaneBuild, type ActivityEventBuildCache } from './activity-event-build-cache'
import type { BuildActivityEventsArgs } from './activity-event-builder'
import {
  attributedActivityTabContext,
  resolveActivityEventOwner,
  type ActivityEventOwner,
  type ActivityTabContext
} from './activity-event-builder-context'
import type { ActivityTabHostIndex } from '@/lib/workspace/activity/activity-tab-hosts'
import { activityLiveAgentState } from './activity-event-state'
import type { LivePaneCacheSlot } from './activity-live-pane-slot-cache'

function emptyLiveSlot(
  cacheKey: string,
  entry: AgentStatusEntry,
  representedTab: StructuredTab | undefined,
  isChatPane: boolean,
  parsedTabId: string | null,
  hasRowWorktree: boolean,
  ownerGeneration: number
): LivePaneCacheSlot {
  return {
    cacheKey,
    entry,
    representedTab,
    isChatPane,
    parsedTabId,
    fromTabContext: false,
    hasRowWorktree,
    contextWorktreeId: null,
    tab: null,
    ownerGeneration,
    orchestration: undefined,
    hasLivePty: false,
    acknowledgedAt: 0,
    clearedAt: 0,
    liveState: null,
    decaysAfter: undefined,
    build: null
  }
}

export type LivePaneBuildContext = {
  args: BuildActivityEventsArgs
  cache: ActivityEventBuildCache | undefined
  tabContext: Map<string, ActivityTabContext>
  tabHostIndex: ActivityTabHostIndex
  ownerCache: Map<string, ActivityEventOwner>
  ownerGeneration: number
  representedTabs: ReadonlyMap<string, StructuredTab>
  ptyIdsByTabId: Record<string, string[]>
  t: Translate | undefined
}

/** Whether a settled chat belongs to a checkout confirmed absent and has nothing live to keep open. */
export function isOrphanedCompletedActivityChat({
  missingWorktree,
  isChatPane,
  entry,
  worktreeId,
  tabHostId,
  worktreeMap,
  repos,
  hasLivePty,
  orchestration,
  rowOrchestration
}: {
  missingWorktree: boolean | undefined
  isChatPane: boolean
  entry: AgentStatusEntry
  worktreeId: string
  tabHostId: ExecutionHostId | null | undefined
  worktreeMap: ReadonlyMap<string, Worktree>
  repos: readonly Repo[] | undefined
  hasLivePty: boolean
  orchestration: AgentStatusOrchestrationContext | undefined
  rowOrchestration: AgentStatusOrchestrationContext | undefined
}): boolean {
  // A deleted checkout has no tab to open. Retain its history and any active assignment.
  return Boolean(
    missingWorktree &&
    isChatPane &&
    entry.state === 'done' &&
    // A chat with no tab host can report a null connection on either a local or a paired repo.
    (entry.connectionId !== null ||
      tabHostId ||
      (!worktreeMap.has(worktreeId) &&
        findIndexedRepoOwner(repos, getRepoIdFromWorktreeId(worktreeId)))) &&
    !entry.structuredHostOwned &&
    !hasLivePty &&
    !hasUnsettledOrchestrationDispatch(orchestration) &&
    !hasUnsettledOrchestrationDispatch(rowOrchestration)
  )
}

/** Build one live status pane's cache slot, resolving its tab, owner, liveness and activity events. */
export function buildLiveActivityPaneSlot(
  ctx: LivePaneBuildContext,
  paneKey: string,
  entry: AgentStatusEntry,
  seenCacheKeys: Set<string> | null
): LivePaneCacheSlot {
  const { args, tabContext, tabHostIndex, ownerCache, ownerGeneration, representedTabs, t } = ctx
  const cacheKey = `live:${paneKey}`
  const representedTab = representedTabs.get(paneKey)
  const parsed = parseAgentStatusPaneIdentity(paneKey, representedTab)
  const isChatPane = chatPaneKeySessionId(paneKey) !== null
  if (!parsed) {
    return emptyLiveSlot(cacheKey, entry, representedTab, isChatPane, null, false, ownerGeneration)
  }
  let hasRowWorktree = false
  let readRowWorktree = false
  const getHasRowWorktree = (): boolean => {
    if (!readRowWorktree) {
      hasRowWorktree = Boolean(args.agentStatusByPaneKey.projection.rowWorktree(paneKey))
      readRowWorktree = true
    }
    return hasRowWorktree
  }
  if (entry.state === 'done' && !representedTab && isChatPane && !getHasRowWorktree()) {
    return emptyLiveSlot(
      cacheKey,
      entry,
      representedTab,
      isChatPane,
      parsed.tabId,
      false,
      ownerGeneration
    )
  }
  const contextFromTab = tabContext.get(parsed.tabId)
  const fromTabContext = contextFromTab !== undefined
  // A tabless pane is listed only where workspace cards list it: finished local panes whose tab closed drop out.
  const context =
    contextFromTab ?? (getHasRowWorktree() ? attributedActivityTabContext(entry) : null)
  if (!context) {
    return emptyLiveSlot(
      cacheKey,
      entry,
      representedTab,
      isChatPane,
      parsed.tabId,
      hasRowWorktree,
      ownerGeneration
    )
  }
  const owner = resolveActivityEventOwner(
    args,
    context,
    entry,
    context.tab.ptyId,
    tabHostIndex,
    ownerCache,
    t
  )
  const orchestration = args.runtimeAgentOrchestrationByPaneKey?.[paneKey]
  const hasLivePty = tabHasLivePty(ctx.ptyIdsByTabId, context.tab.id)
  // Only fresh raw live state proves working; history and orchestration enrichment cannot establish liveness.
  const liveState = activityLiveAgentState(entry, args.now, hasLivePty)
  const acknowledgedAt = args.acknowledgedAgentsByPaneKey[paneKey] ?? 0
  const clearedAt = readWebChatMark(args, 'activityClearedAtByPaneKey', paneKey) ?? 0
  const build = resolvePaneBuild(
    {
      cacheKey,
      source: entry,
      entry,
      orchestration,
      worktree: owner.worktree,
      repo: owner.repo,
      tab: context.tab,
      agentType: entry.agentType ?? 'unknown',
      agentAlive: true,
      acknowledgedAt,
      clearedAt,
      liveState
    },
    ctx.cache,
    seenCacheKeys
  )
  const orphanedChat = isOrphanedCompletedActivityChat({
    missingWorktree: owner.missingWorktree,
    isChatPane,
    entry,
    worktreeId: context.worktreeId,
    tabHostId: tabHostIndex.get(context.worktreeId)?.get(context.tab.id),
    worktreeMap: args.worktreeMap,
    repos: args.repos,
    hasLivePty,
    orchestration,
    rowOrchestration: build.rowEntry.orchestration
  })
  const rawDecaysAfter = agentRowStateDecaysAfter(entry)
  return {
    cacheKey,
    entry,
    representedTab,
    isChatPane,
    parsedTabId: parsed.tabId,
    fromTabContext,
    hasRowWorktree,
    contextWorktreeId: context.worktreeId,
    tab: context.tab,
    ownerGeneration,
    orchestration,
    hasLivePty,
    acknowledgedAt,
    clearedAt,
    liveState,
    // Already-stale rows stay stale while the clock moves forward.
    decaysAfter:
      rawDecaysAfter !== undefined && rawDecaysAfter >= args.now ? rawDecaysAfter : undefined,
    build: orphanedChat ? null : build
  }
}
