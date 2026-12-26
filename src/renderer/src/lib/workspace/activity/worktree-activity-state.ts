import type { AppState } from '@/store/types'
import { getTabIdToWorktreeId } from '../tabs/tab-worktree-index'
import { createAgentStatusEpochSelector } from '../../agent-status/evidence/agent-status-epoch-selector'
import { tabHasLivePty } from '../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { isFreshNonDoneAgentStatus } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { resolveAgentStatusWorktreeId } from '../../../../../shared/agent-status/identity/agent-status-worktree-attribution'
import {
  liveAgentStatusOf,
  strongerLiveAgentStatus,
  type LiveAgentWorktreeStatus
} from '../../../../../shared/sidebar-list/feed-facts/workspace-activity-facts'

type TerminalLikeTab = Pick<TerminalTab, 'id'>
type BrowserLikeTab = Pick<BrowserWorkspace, 'id' | 'isPairedDesktopPage'>

type TabsByWorktree = Record<string, readonly TerminalLikeTab[]>
type PtyIdsByTabId = Record<string, string[]>
type BrowserTabsByWorktree = Record<string, readonly BrowserLikeTab[]>

const EMPTY_WORKTREE_IDS: ReadonlySet<string> = new Set()

export function sameWorktreeIdSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) {
    return true
  }
  if (a.size !== b.size) {
    return false
  }
  for (const value of a) {
    if (!b.has(value)) {
      return false
    }
  }
  return true
}

/** Keep only fresh in-progress agents; disconnected SSH/completed headless rows can outlive actual open sessions. */
export function getWorktreeIdsWithLiveAgent(
  agentStatusByPaneKey: ReadonlyMap<string, AgentStatusEntry> | null | undefined,
  tabsByWorktree: TabsByWorktree | null | undefined,
  now: number
): Set<string> {
  return new Set(getLiveAgentStatusByWorktreeId(agentStatusByPaneKey, tabsByWorktree, now).keys())
}

/** Live-agent worktree ids for a store subscription; recomputes on an agent-status epoch or input change, reusing the prior Set when membership is unchanged. */
export const createLiveAgentWorktreeIdsSelector = () => {
  let previous: Set<string> | null = null
  return createAgentStatusEpochSelector(
    (
      state: Pick<AppState, 'agentStatusEpoch' | 'agentStatusByPaneKey'>,
      tabsByWorktree: TabsByWorktree | null | undefined,
      now: number
    ) => {
      const next = getWorktreeIdsWithLiveAgent(state.agentStatusByPaneKey, tabsByWorktree, now)
      if (previous && sameWorktreeIdSet(previous, next)) {
        return previous
      }
      previous = next
      return next
    }
  )
}

export function getLiveAgentStatusByWorktreeId(
  agentStatusByPaneKey: ReadonlyMap<string, AgentStatusEntry> | null | undefined,
  tabsByWorktree: TabsByWorktree | null | undefined,
  now: number
): Map<string, LiveAgentWorktreeStatus> {
  const result = new Map<string, LiveAgentWorktreeStatus>()
  if (!agentStatusByPaneKey || agentStatusByPaneKey.size === 0) {
    return result
  }
  let worktreeIdByTabId: ReadonlyMap<string, string> | null = null
  for (const entry of agentStatusByPaneKey.values()) {
    if (!isFreshNonDoneAgentStatus(entry, now)) {
      continue
    }
    worktreeIdByTabId ??= getTabIdToWorktreeId(tabsByWorktree)
    const worktreeId = resolveAgentStatusWorktreeId(entry, worktreeIdByTabId)
    if (worktreeId) {
      result.set(
        worktreeId,
        strongerLiveAgentStatus(result.get(worktreeId), liveAgentStatusOf(entry))
      )
    }
  }
  return result
}

/** Another desktop's page streams from there: Sleep here cannot end it, so it keeps nothing awake. */
export function hasOwnBrowserActivity(tabs: readonly BrowserLikeTab[] | undefined): boolean {
  return tabs?.some((tab) => !tab.isPairedDesktopPage) ?? false
}

export function hasActiveWorkspaceActivity(
  worktreeId: string,
  tabsByWorktree: TabsByWorktree | null | undefined,
  ptyIdsByTabId: PtyIdsByTabId | null | undefined,
  browserTabsByWorktree: BrowserTabsByWorktree | null | undefined,
  worktreeIdsWithLiveAgent: ReadonlySet<string>,
  worktreeIdsWithStructuredChat: ReadonlySet<string> = EMPTY_WORKTREE_IDS,
  worktreeIdsWithLivePty?: ReadonlySet<string>
): boolean {
  const hasLiveTerminal =
    worktreeIdsWithLivePty !== undefined
      ? worktreeIdsWithLivePty.has(worktreeId)
      : ptyIdsByTabId != null &&
        (tabsByWorktree?.[worktreeId] ?? []).some((tab) => tabHasLivePty(ptyIdsByTabId, tab.id))
  const hasBrowser = hasOwnBrowserActivity(browserTabsByWorktree?.[worktreeId])
  // Why: a running agent keeps the workspace visible through brief PTY gaps
  // such as an SSH reconnect or an unmounted remote pane. #7197
  const hasLiveAgent = worktreeIdsWithLiveAgent.has(worktreeId)
  // Structured chats lack PTYs/tabsByWorktree entries; their visibility evidence must remain separate from terminal signals.
  const hasStructuredChat = worktreeIdsWithStructuredChat.has(worktreeId)
  return hasLiveTerminal || hasBrowser || hasLiveAgent || hasStructuredChat
}

export function isInactiveWorkspace(
  worktreeId: string,
  tabsByWorktree: TabsByWorktree | null | undefined,
  ptyIdsByTabId: PtyIdsByTabId | null | undefined,
  browserTabsByWorktree: BrowserTabsByWorktree | null | undefined,
  worktreeIdsWithLiveAgent: ReadonlySet<string>,
  worktreeIdsWithStructuredChat: ReadonlySet<string> = EMPTY_WORKTREE_IDS,
  worktreeIdsWithLivePty?: ReadonlySet<string>
): boolean {
  return !hasActiveWorkspaceActivity(
    worktreeId,
    tabsByWorktree,
    ptyIdsByTabId,
    browserTabsByWorktree,
    worktreeIdsWithLiveAgent,
    worktreeIdsWithStructuredChat,
    worktreeIdsWithLivePty
  )
}
