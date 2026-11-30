// Outside React: the order a group's tab bar shows, with the bot's pinned Home first.
import { readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import type { Bot } from '../../../../shared/bot-types'
import type { HostlessChatsAreLocal } from '../../../../shared/bots/bot-home-tab'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { findBotByWorkspace, findBotForChatTab } from './bot-workspace'
import { withBotHomeFirstTabIds, type HomeBotLookup } from '../tab-bar/model/pinned-home-tab'
import { getChatTabLayouts } from '@/lib/workspace/tabs/chat-tab-layout-state'
import { projectChatTabLayouts } from '@/lib/workspace/tabs/chat-tab-layout'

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

/**
 * `tabOrder` as the tab bar shows it, for shortcuts, drops and side closes: tabs the stored order misses follow it, as
 * the bar appends them, and the pinned Home leads wherever it is stored (or missing).
 */
export function displayedTabOrder(
  tabOrder: string[],
  groupTabs: readonly Tab[],
  worktreeId: string,
  homeBotFor: HomeBotLookup | null = readHomeBotLookup(worktreeId)
): string[] {
  const listed = new Set(tabOrder)
  const unlisted = groupTabs.filter((tab) => !listed.has(tab.id)).map((tab) => tab.id)
  const layouts = getChatTabLayouts(worktreeId)
  const order = unlisted.length === 0 ? tabOrder : [...tabOrder, ...unlisted]
  const { rootByTabId } = projectChatTabLayouts(layouts, groupTabs)
  return withBotHomeFirstTabIds(
    rootByTabId.size === 0 ? order : order.filter((id) => (rootByTabId.get(id) ?? id) === id),
    groupTabs,
    homeBotFor
  )
}
