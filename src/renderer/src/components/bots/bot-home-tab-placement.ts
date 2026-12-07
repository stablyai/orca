// Local Home pins reconcile after restore; a paired server that keeps the Home rule owns its pages, older ones keep the existing placement.
import { useEffect } from 'react'
import type { StoreApi } from 'zustand'
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store'
import { readBots, readBotsEnabled, subscribeToBotChanges } from '@/lib/bot-catalog'
import { botHomeRuleApplies } from '@/lib/bot-host-capability'
import { runtimeStatusSubscriptionsFor } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import type { Bot } from '../../../../shared/bot-types'
import {
  isBotHomeTab,
  isBotSideChatTab,
  isHostedBotChatTab,
  selectLocalBotHomeTabs,
  type HostlessChatsAreLocal
} from '../../../../shared/bots/bot-home-tab'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { collectTabGroupLayoutGroupIds } from '../../../../shared/workspace-layout/tab-groups/tab-group-moves'
import { selectBotsEnabled } from '@/lib/bots-enabled'

type TabPlacementState = Pick<
  AppState,
  'unifiedTabsByWorktree' | 'groupsByWorktree' | 'layoutByWorktree'
>

export type BotHomeTabMove =
  | { kind: 'group'; tabId: string; groupId: string }
  | { kind: 'order'; groupId: string; tabOrder: string[] }

/** What puts Home first in the top-left group holding tabs; null when it is there or not open. */
export function botHomeTabMove(
  state: TabPlacementState,
  worktreeId: string,
  bot: Pick<Bot, 'chatSessionId' | 'hostId' | 'folderWorkspaceId'>,
  hostlessAreLocal?: HostlessChatsAreLocal
): BotHomeTabMove | null {
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const home =
    bot.hostId === LOCAL_EXECUTION_HOST_ID
      ? selectLocalBotHomeTabs(tabs, bot, hostlessAreLocal)?.home
      : // Only a tab stamped with this bot's host is its Home: never one saved without a host or another host's.
        tabs.find((tab) => isHostedBotChatTab(tab, bot) && isBotHomeTab(tab, bot))
  const groups = state.groupsByWorktree[worktreeId] ?? []
  if (!home) {
    return null
  }
  const byId = new Map(groups.map((group) => [group.id, group]))
  const inLayoutOrder = [...collectTabGroupLayoutGroupIds(state.layoutByWorktree[worktreeId])]
    .flatMap((id) => byId.get(id) ?? [])
    .concat(groups)
  // An empty split is still choosing what to show; Home joins it only once it holds a tab.
  const target = inLayoutOrder.find((group) => group.tabOrder.length > 0)
  if (!target) {
    return null
  }
  if (!target.tabOrder.includes(home.id)) {
    return { kind: 'group', tabId: home.id, groupId: target.id }
  }
  return target.tabOrder[0] === home.id
    ? null
    : {
        kind: 'order',
        groupId: target.id,
        tabOrder: [home.id, ...target.tabOrder.filter((id) => id !== home.id)]
      }
}

/** Which bot homes a pass revisits; null revisits every bot. */
type PlacementScope = ((worktreeId: string) => boolean) | null

function placeBotHomeTabsOnce(store: StoreApi<AppState>, scope: PlacementScope): void {
  for (const bot of readBots()) {
    const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
    if (!bot.chatSessionId || (scope && !scope(worktreeId))) {
      continue
    }
    // Its host publishes Home's place and pin; moving it here too would fight that host's snapshots.
    if (
      bot.hostId !== LOCAL_EXECUTION_HOST_ID &&
      botHomeRuleApplies(bot, runtimeStatusSubscriptionsFor(store).readStatuses())
    ) {
      continue
    }
    // A focused duplicate hands focus to Home only after Home's final move, which keeps the destination's selection.
    let focusHomeId: string | null = null
    // Tab moves leave the workspace records alone, so one answer serves the whole pass.
    const hostlessAreLocal = hostlessChatsAreLocal(store.getState(), worktreeId)
    if (bot.hostId === LOCAL_EXECUTION_HOST_ID) {
      const state = store.getState()
      if (!state.workspaceSessionReady) {
        continue
      }
      const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
      const selection = selectLocalBotHomeTabs(tabs, bot, hostlessAreLocal)
      if (!selection) {
        continue
      }
      const { home, duplicates } = selection
      for (const duplicate of duplicates) {
        const focusedDuplicate =
          state.activeGroupIdByWorktree[worktreeId] === duplicate.groupId &&
          state.groupsByWorktree[worktreeId]?.some(
            (group) => group.id === duplicate.groupId && group.activeTabId === duplicate.id
          )
        if (focusedDuplicate) {
          focusHomeId = home.id
        }
        store.getState().closeUnifiedTab(duplicate.id, {
          preserveAgentSession: true,
          preserveWorktreeSelection: true,
          recordInteraction: false
        })
      }
      for (const tab of tabs) {
        if (tab.isPinned && isBotSideChatTab(tab, bot, hostlessAreLocal)) {
          store.getState().unpinTab(tab.id, { recordInteraction: false })
        }
      }
      if (!home.isPinned) {
        store.getState().pinTab(home.id, { recordInteraction: false })
      }
    }
    const move = botHomeTabMove(store.getState(), worktreeId, bot, hostlessAreLocal)
    if (move?.kind === 'group') {
      store
        .getState()
        .moveUnifiedTabToGroup(move.tabId, move.groupId, { index: 0, recordInteraction: false })
    } else if (move) {
      store.getState().reorderUnifiedTabs(move.groupId, move.tabOrder, { recordInteraction: false })
    }
    if (focusHomeId) {
      store.getState().activateTab(focusHomeId, { worktreeId, recordFocus: false })
    }
  }
}

function createBotHomeTabPlacer(store: StoreApi<AppState>): (scope?: PlacementScope) => void {
  let running = false
  return (scope = null) => {
    if (running || !readBotsEnabled()) {
      return
    }
    running = true
    try {
      placeBotHomeTabsOnce(store, scope)
    } finally {
      running = false
    }
  }
}

function layoutChanged(state: AppState, previous: AppState, worktreeId: string): boolean {
  return (
    state.unifiedTabsByWorktree[worktreeId] !== previous.unifiedTabsByWorktree[worktreeId] ||
    state.groupsByWorktree[worktreeId] !== previous.groupsByWorktree[worktreeId] ||
    state.layoutByWorktree[worktreeId] !== previous.layoutByWorktree[worktreeId]
  )
}

/** Inputs every bot's placement reads besides its own tabs: who owns a workspace, whether bots run,
 *  and which hosts publish Home themselves. */
function placementInputsChanged(state: AppState, previous: AppState): boolean {
  return (
    state.workspaceSessionReady !== previous.workspaceSessionReady ||
    // Hostless chats are claimed from these records, which can arrive after the tabs.
    selectFolderWorkspaces(state) !== selectFolderWorkspaces(previous) ||
    state.projectGroups !== previous.projectGroups ||
    state.restoredRuntimeHostIdByWorkspaceSessionKey !==
      previous.restoredRuntimeHostIdByWorkspaceSessionKey ||
    state.repos !== previous.repos ||
    state.worktreesByRepo !== previous.worktreesByRepo ||
    state.detectedWorktreesByRepo !== previous.detectedWorktreesByRepo ||
    state.runtimeEnvironments !== previous.runtimeEnvironments ||
    state.runtimeEnvironmentCatalogHydrated !== previous.runtimeEnvironmentCatalogHydrated ||
    state.removedRuntimeEnvironmentIds !== previous.removedRuntimeEnvironmentIds ||
    state.settings?.activeRuntimeEnvironmentId !== previous.settings?.activeRuntimeEnvironmentId ||
    selectBotsEnabled(state) !== selectBotsEnabled(previous) ||
    state.runtimeStatusByEnvironmentId !== previous.runtimeStatusByEnvironmentId
  )
}

/** Puts Home back after any change to tabs, groups or splits, whatever made it: drags, closes, restores, opens. */
export function installBotHomeTabPlacement(store: StoreApi<AppState> = useAppStore): () => void {
  const place = createBotHomeTabPlacer(store)
  const stopStore = store.subscribe((state, previous) => {
    if (placementInputsChanged(state, previous)) {
      place()
    } else if (
      state.unifiedTabsByWorktree !== previous.unifiedTabsByWorktree ||
      state.groupsByWorktree !== previous.groupsByWorktree ||
      state.layoutByWorktree !== previous.layoutByWorktree
    ) {
      // A tab edit or drag elsewhere leaves every bot's Home where it was; revisit only homes it touched.
      place((worktreeId) => layoutChanged(state, previous, worktreeId))
    }
  })
  const stopBots = subscribeToBotChanges(() => place())
  place()
  return () => {
    stopStore()
    stopBots()
  }
}

export function useBotHomeTabPlacement(): void {
  useEffect(() => installBotHomeTabPlacement(), [])
}
