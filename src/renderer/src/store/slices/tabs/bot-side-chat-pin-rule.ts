// A bot's Home holds the left of its page; a side chat its host would not keep pinned never pins, whichever path asks.
import { readBots } from '@/lib/bot-catalog-snapshot'
import { botHostHasCapability, botPinRule, type BotPinRule } from '@/lib/bot-host-capability'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { BOTS_HOME_PIN_SESSION_TABS_SIDE_CHATS_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { isHostedBotChatTab, isPinRefusedSideChatTab } from '#shared/bots/chats/bot-home-tab'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { serverLayoutApplyFor } from '@/runtime/workspace-layout/server/server-layout-apply'
import { parseRoutableExecutionHostId } from '#shared/execution-host/execution-host'
import { isOwnWorkspaceKey } from '@/lib/workspace/ownership/own-workspace-entries'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { AppState, AppStoreGet } from '../../types'
import type { RuntimeStatuses } from '../runtime-status/views/runtime-status-subscriptions'
import type { TabPinOptions, TabsSlice } from './tabs-slice-contract'
import { findTabAndWorktree } from './tab-group-state'

/** Whether a remote side chat's host refuses its pin outright: an older host, or a teammate's list,
 *  which the host serves without a layout to keep the pin in. */
export function sideChatPinRefusedByRule(tab: Pick<Tab, 'worktreeId'>, rule: BotPinRule): boolean {
  return rule === 'home-only' || (rule === 'home' && !isOwnWorkspaceKey(tab.worktreeId))
}

/** Whether the pin goes to the host's main, which keeps it with Home first; drawn in this window
 *  alone, the host's next tab list would unpin it. */
function sideChatPinReachesHost(
  state: AppState,
  tab: Tab,
  statuses: RuntimeStatuses,
  opts?: TabPinOptions
): boolean {
  // The sender's own resolver: a twin's workspace goes to local main, never the chat's host.
  const environmentId = runtimeEnvironmentIdUnlessTwin(state, tab.worktreeId)
  const host = parseRoutableExecutionHostId(tab.executionHostId)
  if (environmentId === null || host?.kind !== 'runtime' || host.environmentId !== environmentId) {
    return false
  }
  // A pin main's layout does not take is drawn here and mirrored by session.tabs.setTabProps.
  return (
    botHostHasCapability(
      host.id,
      BOTS_HOME_PIN_SESSION_TABS_SIDE_CHATS_RUNTIME_CAPABILITY,
      statuses
    ) ||
    (!opts?.layoutOwnerHandled &&
      serverLayoutApplyFor(
        environmentId,
        tab.worktreeId,
        { type: 'setTabProps', tabId: tab.id, isPinned: true },
        state
      ) !== null)
  )
}

/** `pinTab` that leaves a remote side chat unpinned where its host would not keep the pin; unpinning is never refused. */
export function refusingBotSideChats(
  get: AppStoreGet,
  readStatuses: () => RuntimeStatuses,
  pinTab: TabsSlice['pinTab']
): TabsSlice['pinTab'] {
  return (tabId, opts) => {
    const state = get()
    const tab = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)?.tab
    // The tab's own host names its bot, so the same workspace id on two hosts cannot borrow a rule.
    const hostlessAreLocal = tab ? hostlessChatsAreLocal(state, tab.worktreeId) : undefined
    const bot = tab
      ? (readBots().find((candidate) => isHostedBotChatTab(tab, candidate, hostlessAreLocal)) ??
        null)
      : null
    if (tab && selectBotsEnabled(state) && isPinRefusedSideChatTab(tab, bot, hostlessAreLocal)) {
      const statuses = readStatuses()
      const rule = botPinRule(bot, statuses)
      if (
        sideChatPinRefusedByRule(tab, rule) ||
        (rule === 'home' && !sideChatPinReachesHost(state, tab, statuses, opts))
      ) {
        return
      }
    }
    pinTab(tabId, opts)
  }
}
