// A bot's Home holds the left of its page; a side chat its host would not keep pinned never pins, whichever path asks.
import { readBots } from '@/lib/bot-catalog-snapshot'
import { botPinRule, type BotPinRule } from '@/lib/bot-host-capability'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import {
  isHostedBotChatTab,
  isPinRefusedSideChatTab
} from '../../../../../shared/bots/bot-home-tab'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { serverLayoutApplyFor } from '@/runtime/workspace-layout/server/server-layout-apply'
import { parseRoutableExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isPersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../types'
import type { RuntimeStatuses } from '../runtime-status/views/runtime-status-subscriptions'
import type { TabPinOptions, TabsSlice, TabsSliceGet } from './tabs-slice-contract'
import { findTabAndWorktree } from './tab-group-state'

/** Whether a remote side chat's host refuses its pin outright: an older host, or a teammate's list,
 *  which the host serves without a layout to keep the pin in. */
export function sideChatPinRefusedByRule(tab: Pick<Tab, 'worktreeId'>, rule: BotPinRule): boolean {
  return rule === 'home-only' || (rule === 'home' && isPersonWorkspaceKey(tab.worktreeId))
}

/** Whether the pin goes to the host's main, which keeps it with Home first; drawn in this window
 *  alone, the host's next tab list would unpin it. */
function sideChatPinReachesHost(state: AppState, tab: Tab, opts?: TabPinOptions): boolean {
  if (opts?.layoutOwnerHandled) {
    return false
  }
  // The sender's own resolver: a twin's workspace goes to local main, never the chat's host.
  const environmentId = runtimeEnvironmentIdUnlessTwin(state, tab.worktreeId)
  const host = parseRoutableExecutionHostId(tab.executionHostId)
  return (
    environmentId !== null &&
    host?.kind === 'runtime' &&
    host.environmentId === environmentId &&
    serverLayoutApplyFor(
      environmentId,
      tab.worktreeId,
      { type: 'setTabProps', tabId: tab.id, isPinned: true },
      state
    ) !== null
  )
}

/** `pinTab` that leaves a remote side chat unpinned where its host would not keep the pin; unpinning is never refused. */
export function refusingBotSideChats(
  get: TabsSliceGet,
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
      const rule = botPinRule(bot, readStatuses())
      if (
        sideChatPinRefusedByRule(tab, rule) ||
        (rule === 'home' && !sideChatPinReachesHost(state, tab, opts))
      ) {
        return
      }
    }
    pinTab(tabId, opts)
  }
}
