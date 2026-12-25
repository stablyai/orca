import type { BrowserWorkspace } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import {
  getStructuredAgentSessionTabs,
  structuredTabPaneKey,
  type StructuredTab
} from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { createWorktreeTabBucketProjection } from '@/lib/workspace/tabs/worktree-tab-bucket-projection'
import { tabHasLivePty } from '../../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import { sameWorktreeIdSet } from '@/lib/workspace/activity/worktree-activity-state'
import type { StructuredChatSleptAtByPaneKey } from '@/store/slices/agent-status/structured-sessions/structured-chat-slept-at'

export type TerminalActivityTab = Pick<TerminalTab, 'id'>
export type BrowserActivityTab = Pick<BrowserWorkspace, 'id' | 'isPairedDesktopPage'>

export function createVisibleWorktreeTerminalActivityProjection(
  onInspectBucket?: (worktreeId: string) => void
) {
  return createWorktreeTabBucketProjection<TerminalTab, TerminalActivityTab>({
    projectTab: (tab) => ({ id: tab.id }),
    isSameProjectedTab: (previousTab, nextTab) => previousTab.id === nextTab.id,
    onInspectBucket
  })
}

const terminalProjection = createVisibleWorktreeTerminalActivityProjection()

export function getVisibleWorktreeTerminalActivityTabs(
  tabsByWorktree: Record<string, TerminalTab[]>
): Record<string, TerminalActivityTab[]> {
  return terminalProjection.project(tabsByWorktree)
}

const browserProjection = createWorktreeTabBucketProjection<BrowserWorkspace, BrowserActivityTab>({
  projectTab: (tab) => ({ id: tab.id, isPairedDesktopPage: tab.isPairedDesktopPage }),
  isSameProjectedTab: (previousTab, nextTab) =>
    previousTab.id === nextTab.id && previousTab.isPairedDesktopPage === nextTab.isPairedDesktopPage
})

export function getVisibleWorktreeBrowserActivityTabs(
  browserTabsByWorktree: Record<string, BrowserWorkspace[]>
): Record<string, BrowserActivityTab[]> {
  return browserProjection.project(browserTabsByWorktree)
}

export const EMPTY_STRUCTURED_CHAT_WORKTREE_IDS: ReadonlySet<string> = new Set()
const EMPTY_SLEPT_CHATS: StructuredChatSleptAtByPaneKey = {}
const structuredChatWorktreeIds = new WeakMap<
  readonly StructuredTab[],
  WeakMap<StructuredChatSleptAtByPaneKey, ReadonlySet<string>>
>()
let lastStructuredChatWorktreeIds: ReadonlySet<string> = EMPTY_STRUCTURED_CHAT_WORKTREE_IDS

/** Only explicit Sleep marks rest a structured chat; idle child teardown or restart must not hide its workspace. */
export function getWorktreeIdsWithStructuredChat(
  unifiedTabsByWorktree: Record<string, Tab[]> | null | undefined,
  structuredChatSleptAtByPaneKey: StructuredChatSleptAtByPaneKey = EMPTY_SLEPT_CHATS
): ReadonlySet<string> {
  if (!unifiedTabsByWorktree) {
    return EMPTY_STRUCTURED_CHAT_WORKTREE_IDS
  }
  // Keyed by the chat list, which keeps its identity across terminal title and focus writes.
  const chats = getStructuredAgentSessionTabs(unifiedTabsByWorktree)
  const cached = structuredChatWorktreeIds.get(chats)?.get(structuredChatSleptAtByPaneKey)
  if (cached) {
    return cached
  }
  const computed = new Set<string>()
  for (const tab of chats) {
    if (structuredChatSleptAtByPaneKey[structuredTabPaneKey(tab)] === null) {
      computed.add(tab.worktreeId)
    }
  }
  const worktreeIds =
    computed.size === 0
      ? EMPTY_STRUCTURED_CHAT_WORKTREE_IDS
      : sameWorktreeIdSet(lastStructuredChatWorktreeIds, computed)
        ? lastStructuredChatWorktreeIds
        : computed
  lastStructuredChatWorktreeIds = worktreeIds
  const bySleptAt = structuredChatWorktreeIds.get(chats) ?? new WeakMap()
  bySleptAt.set(structuredChatSleptAtByPaneKey, worktreeIds)
  structuredChatWorktreeIds.set(chats, bySleptAt)
  return worktreeIds
}

export function getStructuredChatWorktreeIds(
  showSleepingWorkspaces: boolean,
  unifiedTabsByWorktree: Record<string, Tab[]> | null | undefined,
  structuredChatSleptAtByPaneKey: StructuredChatSleptAtByPaneKey = EMPTY_SLEPT_CHATS
): ReadonlySet<string> {
  return showSleepingWorkspaces
    ? EMPTY_STRUCTURED_CHAT_WORKTREE_IDS
    : getWorktreeIdsWithStructuredChat(unifiedTabsByWorktree, structuredChatSleptAtByPaneKey)
}

const EMPTY_LIVE_PTY_WORKTREE_IDS: ReadonlySet<string> = new Set()
const livePtyWorktreeIdsCache = new WeakMap<
  Record<string, TerminalActivityTab[]>,
  WeakMap<Record<string, string[]>, ReadonlySet<string>>
>()
let lastLivePtyWorktreeIds: ReadonlySet<string> = EMPTY_LIVE_PTY_WORKTREE_IDS

/** Reuse Set identity when PTY binds/exits do not change which worktrees have at least one live PTY. */
export function getWorktreeIdsWithLivePty(
  tabsByWorktree: Record<string, TerminalTab[]>,
  ptyIdsByTabId: Record<string, string[]>
): ReadonlySet<string> {
  const projectedTabs = getVisibleWorktreeTerminalActivityTabs(tabsByWorktree)
  const cached = livePtyWorktreeIdsCache.get(projectedTabs)?.get(ptyIdsByTabId)
  if (cached) {
    return cached
  }
  const computed = new Set<string>()
  for (const [worktreeId, tabs] of Object.entries(projectedTabs)) {
    if (tabs.some((tab) => tabHasLivePty(ptyIdsByTabId, tab.id))) {
      computed.add(worktreeId)
    }
  }
  const worktreeIds =
    computed.size === 0
      ? EMPTY_LIVE_PTY_WORKTREE_IDS
      : sameWorktreeIdSet(lastLivePtyWorktreeIds, computed)
        ? lastLivePtyWorktreeIds
        : computed
  lastLivePtyWorktreeIds = worktreeIds
  const byPty = livePtyWorktreeIdsCache.get(projectedTabs) ?? new WeakMap()
  byPty.set(ptyIdsByTabId, worktreeIds)
  livePtyWorktreeIdsCache.set(projectedTabs, byPty)
  return worktreeIds
}
