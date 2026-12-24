import type { Bot } from '../../../../shared/bot-types'
import {
  agentListStatusNeedsYou,
  type AgentListStatus
} from '../../../../shared/agent-status/presentation/agent-list-status'
import { chatPaneKeySessionId } from '../../../../shared/agent-session/view/chat-pane-address'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  MAX_MENU_BAR_ACTIVITY_ITEMS_PER_SECTION,
  type MenuBarActivityItem,
  type MenuBarActivityItemStatus,
  type MenuBarActivitySnapshot
} from '../../../../shared/tray/menu-bar-activity-types'
import type { AgentPaneThread } from '@/components/activity/threads/activity-thread-types'
import { activityThreadStatusId } from '@/components/activity/threads/activity-thread-presentation'
import { collectHiddenChildAgentPaneKeys } from '@/components/activity/threads/activity-thread-child-agent'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { getActivityThreadWorkspaceTitle } from '@/lib/workspace/activity/activity-thread-display'

export type MenuBarActivityDerivationInput = {
  /** Activity threads after the Activity list's scope filter (matching SidebarAgentsList). */
  readonly threads: readonly AgentPaneThread[]
  /** Unscoped threads for child-agent lineage classification so scoped-out parents do not orphan workers. */
  readonly lineageThreads?: readonly AgentPaneThread[]
  readonly showChildAgents?: boolean
  readonly bots: readonly Bot[]
  readonly defaultHostId: ExecutionHostId
}

type MenuBarRankedItem = {
  readonly item: MenuBarActivityItem
  readonly priority: number
  readonly timestamp: number
}

function mapUnreadStatus(status: AgentListStatus): MenuBarActivityItemStatus {
  if (agentListStatusNeedsYou(status)) {
    return 'needs-you'
  }
  if (status === 'failed') {
    return 'failed'
  }
  if (status === 'done' || status === 'unconfirmed') {
    return 'done'
  }
  return 'unread'
}

function unreadPriority(status: MenuBarActivityItemStatus): number {
  switch (status) {
    case 'needs-you':
      return 0
    case 'failed':
      return 1
    case 'done':
      return 2
    case 'unread':
      return 3
    case 'working':
      return 4
  }
}

function compareRanked(a: MenuBarRankedItem, b: MenuBarRankedItem): number {
  if (a.priority !== b.priority) {
    return a.priority - b.priority
  }
  if (a.timestamp !== b.timestamp) {
    return b.timestamp - a.timestamp
  }
  return a.item.key < b.item.key ? -1 : a.item.key > b.item.key ? 1 : 0
}

function buildThreadItem(
  thread: AgentPaneThread,
  status: MenuBarActivityItemStatus,
  bots: readonly Bot[],
  defaultHostId: ExecutionHostId
): MenuBarRankedItem {
  const hostId = getWorktreeExecutionHostId(
    thread.worktree,
    thread.repo ?? undefined,
    defaultHostId
  )
  const bot = findBotByWorkspace(bots, thread.worktree.id, hostId)
  const sessionId = chatPaneKeySessionId(thread.paneKey)
  const workspaceTitle = getActivityThreadWorkspaceTitle(thread.worktree)
  const taskTitle = thread.paneTitle.trim() || workspaceTitle
  const repoName = thread.repo?.displayName?.trim()
  // Match Activity thread rows: task/session title first, then bot/workspace/project source as context.
  const title = taskTitle
  const sourceLabel = bot?.name.trim() || (workspaceTitle !== taskTitle ? workspaceTitle : '')
  const context = sourceLabel
    ? sourceLabel !== title
      ? sourceLabel
      : undefined
    : repoName && repoName !== title
      ? repoName
      : undefined
  const target = bot
    ? ({
        kind: 'bot',
        botId: bot.id,
        hostId: bot.hostId,
        homeWorkspaceKey: folderWorkspaceKey(bot.folderWorkspaceId),
        ...(sessionId ? { sessionId } : {})
      } as const)
    : ({
        kind: 'workspace',
        worktreeId: thread.worktree.id,
        executionHostId: hostId,
        paneKey: thread.paneKey,
        ...(sessionId ? { isChat: true } : {})
      } as const)

  return {
    item: {
      key: `pane:${thread.paneKey}`,
      title,
      ...(context ? { context } : {}),
      status,
      target
    },
    priority: unreadPriority(status),
    timestamp: thread.latestTimestamp || 0
  }
}

/**
 * Derive Unread (completed / attention-needing) and Working menu bar counts & dropdown lists
 * directly from the Activity thread list so menu bar numbers and rows match the in-app Activity list.
 */
export function buildMenuBarActivitySnapshot(
  input: MenuBarActivityDerivationInput
): MenuBarActivitySnapshot {
  const hiddenChildPaneKeys =
    input.showChildAgents === true
      ? null
      : collectHiddenChildAgentPaneKeys(input.lineageThreads ?? input.threads)
  const unreadRanked: MenuBarRankedItem[] = []
  const workingRanked: MenuBarRankedItem[] = []
  const seenUnreadKeys = new Set<string>()
  const seenWorkingKeys = new Set<string>()

  for (const thread of input.threads) {
    if (hiddenChildPaneKeys?.has(thread.paneKey)) {
      continue
    }
    const statusId = activityThreadStatusId(thread)
    const isWorking = statusId === 'working' || statusId === 'monitoring'
    if (isWorking) {
      const ranked = buildThreadItem(thread, 'working', input.bots, input.defaultHostId)
      if (!seenWorkingKeys.has(ranked.item.key)) {
        seenWorkingKeys.add(ranked.item.key)
        workingRanked.push(ranked)
      }
      continue
    }

    const needsYou =
      agentListStatusNeedsYou(statusId) &&
      (thread.currentAgentState === 'waiting' ||
        thread.currentAgentState === 'blocked' ||
        thread.migrationUnsupportedPtyId !== undefined)

    // Working threads are already counted above; everything else with an unread mark or live ask counts as unread.
    if (needsYou || thread.unread) {
      const status = needsYou ? 'needs-you' : mapUnreadStatus(statusId)
      const ranked = buildThreadItem(thread, status, input.bots, input.defaultHostId)
      if (!seenUnreadKeys.has(ranked.item.key)) {
        seenUnreadKeys.add(ranked.item.key)
        unreadRanked.push(ranked)
      }
    }
  }

  unreadRanked.sort(compareRanked)
  workingRanked.sort(compareRanked)

  return {
    unreadTotal: unreadRanked.length,
    unread: unreadRanked
      .slice(0, MAX_MENU_BAR_ACTIVITY_ITEMS_PER_SECTION)
      .map((entry) => entry.item),
    workingTotal: workingRanked.length,
    working: workingRanked
      .slice(0, MAX_MENU_BAR_ACTIVITY_ITEMS_PER_SECTION)
      .map((entry) => entry.item)
  }
}
