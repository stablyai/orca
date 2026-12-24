// Outside React: the order a group's tab bar shows, with the bot's pinned Home first.
import { readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import type { Bot } from '../../../../shared/bot-types'
import type { HostlessChatsAreLocal } from '../../../../shared/bots/bot-home-tab'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { findBotByWorkspace, findBotForChatTab } from './bot-workspace'
import {
  findBotHomeTab,
  pinnedFirst,
  withBotHomeFirstTabIds,
  type HomeBotLookup
} from '../tab-bar/model/pinned-home-tab'
import {
  getActiveTabNavOrder,
  type VisibleTabRef
} from '@/lib/workspace/tabs/order/group-tab-order'

const NO_HOSTLESS_CHATS: HostlessChatsAreLocal = () => false

/**
 * The bot whose home `worktreeId` is, asked per tab host as each row asks; a tab saved without a host has one only
 * when `hostlessAreLocal` proves this app owns the workspace. Null when no bot on any host calls it home, so the strip
 * skips the Home search outright.
 */
export function homeBotLookupFor(
  bots: readonly Bot[],
  worktreeId: string,
  hostlessAreLocal: HostlessChatsAreLocal = NO_HOSTLESS_CHATS
): HomeBotLookup | null {
  // Why the host-free lookup decides: every bot is indexed by its home alone as well as by host and home.
  if (findBotByWorkspace(bots, worktreeId) === null) {
    return null
  }
  return (hostId) => findBotForChatTab(bots, worktreeId, hostId, hostlessAreLocal)
}

/** `homeBotLookupFor` on the catalog and this app's records, as the tab bar reads them; none with bots off. */
export function readHomeBotLookup(worktreeId: string): HomeBotLookup | null {
  return readBotsEnabled()
    ? homeBotLookupFor(
        readBots(),
        worktreeId,
        hostlessChatsAreLocal(useAppStore.getState(), worktreeId)
      )
    : null
}

export function reconciledTabOrder(tabOrder: string[], groupTabs: readonly Tab[]): string[] {
  const listed = new Set(tabOrder)
  const unlisted = groupTabs.filter((tab) => !listed.has(tab.id)).map((tab) => tab.id)
  return unlisted.length === 0 ? tabOrder : [...tabOrder, ...unlisted]
}

/** Match the strip for number shortcuts and directional closes, including tabs missing from storage. */
export function displayedTabOrder(
  tabOrder: string[],
  groupTabs: readonly Tab[],
  worktreeId: string,
  homeBotFor: HomeBotLookup | null = readHomeBotLookup(worktreeId)
): string[] {
  return withBotHomeFirstTabIds(reconciledTabOrder(tabOrder, groupTabs), groupTabs, homeBotFor)
}

/**
 * The active group's keyboard order as the tab bar draws it: the pinned Home first, wherever its group stores it. Next,
 * previous and move then step to the visually adjacent tab; `pinnedHomeTabId` names the Home that never moves.
 */
export function displayedTabNavOrder(
  state: Parameters<typeof getActiveTabNavOrder>[0],
  worktreeId: string,
  homeBotFor: HomeBotLookup | null = readHomeBotLookup(worktreeId)
): { refs: VisibleTabRef[]; pinnedHomeTabId: string | null } {
  const visible = getActiveTabNavOrder(state, worktreeId)
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  if (!homeBotFor && !tabs.some((tab) => tab.isPinned)) {
    return { refs: visible, pinnedHomeTabId: null }
  }
  const tabsById = new Map(tabs.map((tab) => [tab.id, tab]))
  const refs = pinnedFirst(visible, (ref) => !!ref.tabId && !!tabsById.get(ref.tabId)?.isPinned)
  if (!homeBotFor) {
    return { refs, pinnedHomeTabId: null }
  }
  const drawnTabs = refs.flatMap((ref) => (ref.tabId ? (tabsById.get(ref.tabId) ?? []) : []))
  const home = findBotHomeTab(drawnTabs, homeBotFor)
  if (!home) {
    return { refs, pinnedHomeTabId: null }
  }
  const homeRef = refs.find((ref) => ref.tabId === home.id)
  return {
    refs: homeRef ? [homeRef, ...refs.filter((ref) => ref !== homeRef)] : refs,
    pinnedHomeTabId: home.id
  }
}
