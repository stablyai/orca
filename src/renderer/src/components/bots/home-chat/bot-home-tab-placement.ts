// Local Home pins reconcile after restore; a paired server that keeps the Home rule owns its pages, older ones keep the existing placement.
import { useEffect } from 'react'
import type { StoreApi } from 'zustand'
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store'
import { readBots, readBotsEnabled, subscribeToBotChanges } from '@/lib/bot-catalog'
import { botHomeRuleApplies } from '@/lib/bot-host-capability'
import { runtimeStatusSubscriptionsFor } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import type { Bot } from '../../../../../shared/bot-types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  isBotHomeTab,
  isHostedBotChatTab,
  selectLocalBotHomeTabs,
  type HostlessChatsAreLocal
} from '../../../../../shared/bots/chats/bot-home-tab'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  isWorkspaceOwnedByThisWindow,
  subscribeWindowOwnershipSnapshot,
  workspaceIdentityForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { collectTabGroupLayoutGroupIds } from '../../../../../shared/workspace-layout/tab-groups/tab-group-moves'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { keepHomeShown, type ShownHomeGroups } from './bot-home-shown-group'

type TabPlacementState = Pick<
  AppState,
  'unifiedTabsByWorktree' | 'groupsByWorktree' | 'layoutByWorktree'
>

export type BotHomeTabMove =
  | { kind: 'group'; tabId: string; groupId: string }
  | { kind: 'order'; groupId: string; tabOrder: string[] }

/** Groups of `(hostId, worktreeId)` claimed by another window (tab windows); undefined when none. */
export function claimedElsewhereGroupIds(
  snapshot: WindowOwnershipSnapshot,
  hostId: ExecutionHostId,
  worktreeId: string,
  thisWindowKey: string = currentWindowKey()
): ReadonlySet<string> | undefined {
  if (snapshot.claims.length === 0) {
    return undefined
  }
  const targetIdentity = workspaceIdentityForRenderer(worktreeId, hostId)
  let excluded: Set<string> | undefined
  for (const entry of snapshot.claims) {
    if (entry.windowKey === thisWindowKey) {
      continue
    }
    for (const claim of entry.claims) {
      if (
        claim.kind === 'group' &&
        workspaceIdentityOf(claim.hostId, claim.workspaceKey) === targetIdentity
      ) {
        excluded ??= new Set()
        excluded.add(claim.groupId)
      }
    }
  }
  return excluded
}

/** What puts Home first in the top-left group holding tabs among groups this window shows; null when it is there or not open. */
export function botHomeTabMove(
  state: TabPlacementState,
  worktreeId: string,
  bot: Pick<Bot, 'chatSessionId' | 'hostId' | 'folderWorkspaceId'>,
  hostlessAreLocal?: HostlessChatsAreLocal,
  excludedGroupIds?: ReadonlySet<string>
): BotHomeTabMove | null {
  const allTabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const tabs = excludedGroupIds
    ? allTabs.filter((tab) => !excludedGroupIds.has(tab.groupId))
    : allTabs
  const home =
    bot.hostId === LOCAL_EXECUTION_HOST_ID
      ? selectLocalBotHomeTabs(tabs, bot, hostlessAreLocal)?.home
      : // Only a tab stamped with this bot's host is its Home: never one saved without a host or another host's.
        tabs.find((tab) => isHostedBotChatTab(tab, bot) && isBotHomeTab(tab, bot))
  const allGroups = state.groupsByWorktree[worktreeId] ?? []
  const groups = excludedGroupIds
    ? allGroups.filter((group) => !excludedGroupIds.has(group.id))
    : allGroups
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

function placeBotHomeTabsOnce(
  store: StoreApi<AppState>,
  scope: PlacementScope,
  shown: ShownHomeGroups,
  moveToGroup: (worktreeId: string, tabId: string, groupId: string, thenShow: boolean) => void
): void {
  const ownershipSnapshot = getWindowOwnershipSnapshot()
  const thisWindowKey = currentWindowKey()
  for (const bot of readBots()) {
    const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
    if (
      !bot.chatSessionId ||
      (scope && !scope(worktreeId)) ||
      !isWorkspaceOwnedByThisWindow(worktreeId, bot.hostId, ownershipSnapshot)
    ) {
      continue
    }
    const excludedGroupIds = claimedElsewhereGroupIds(
      ownershipSnapshot,
      bot.hostId,
      worktreeId,
      thisWindowKey
    )
    // Its host publishes Home's place and pin; moving it here too would fight that host's snapshots.
    if (
      bot.hostId !== LOCAL_EXECUTION_HOST_ID &&
      botHomeRuleApplies(bot, runtimeStatusSubscriptionsFor(store).readStatuses())
    ) {
      continue
    }
    // A focused duplicate hands focus to Home only after Home's final move, which keeps the destination's selection.
    let focusHomeId: string | null = null
    let localHome: Tab | null = null
    // Tab moves leave the workspace records alone, so one answer serves the whole pass.
    const hostlessAreLocal = hostlessChatsAreLocal(store.getState(), worktreeId)
    if (bot.hostId === LOCAL_EXECUTION_HOST_ID) {
      const state = store.getState()
      if (!state.workspaceSessionReady) {
        continue
      }
      const allTabs = state.unifiedTabsByWorktree[worktreeId] ?? []
      const tabs = excludedGroupIds
        ? allTabs.filter((tab) => !excludedGroupIds.has(tab.groupId))
        : allTabs
      const selection = selectLocalBotHomeTabs(tabs, bot, hostlessAreLocal)
      if (!selection) {
        keepHomeShown(store, shown, worktreeId, undefined)
        continue
      }
      const { home, duplicates } = selection
      localHome = home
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
      if (!home.isPinned) {
        store.getState().pinTab(home.id, { recordInteraction: false })
      }
    }
    // Also before the move: it lands without being selected.
    if (localHome && shown.has(worktreeId)) {
      keepHomeShown(store, shown, worktreeId, localHome)
    }
    const move = botHomeTabMove(
      store.getState(),
      worktreeId,
      bot,
      hostlessAreLocal,
      excludedGroupIds
    )
    if (move?.kind === 'group') {
      moveToGroup(worktreeId, move.tabId, move.groupId, focusHomeId !== null)
    } else if (move) {
      store.getState().reorderUnifiedTabs(move.groupId, move.tabOrder, { recordInteraction: false })
    }
    if (focusHomeId && move?.kind !== 'group') {
      store.getState().activateTab(focusHomeId, { worktreeId, recordFocus: false })
    }
    if (localHome) {
      keepHomeShown(store, shown, worktreeId, localHome)
    }
  }
}

function createBotHomeTabPlacer(store: StoreApi<AppState>) {
  let running = false
  let stopped = false
  const shown: ShownHomeGroups = new Map()
  const pending = new Map<string, { moveKey: string; thenShow: boolean }>()
  const moveToGroup = (
    worktreeId: string,
    tabId: string,
    groupId: string,
    thenShow: boolean
  ): void => {
    const moveKey = `${tabId}\0${groupId}`
    const held = pending.get(worktreeId)
    if (held?.moveKey === moveKey) {
      held.thenShow ||= thenShow
      return
    }
    const move = { moveKey, thenShow: thenShow || held?.thenShow === true }
    pending.set(worktreeId, move)
    const settle = (fallback: boolean): void => {
      if (pending.get(worktreeId) !== move) {
        return
      }
      pending.delete(worktreeId)
      if (fallback) {
        store
          .getState()
          .moveUnifiedTabToGroup(tabId, groupId, { index: 0, recordInteraction: false })
      }
      // Shown any sooner, Home would be selected in the group it is leaving.
      if (move.thenShow) {
        store.getState().activateTab(tabId, { worktreeId, recordFocus: false })
      }
    }
    const sent = sendLayoutApply(
      store.getState(),
      worktreeId,
      { type: 'moveTab', tabId, toGroupId: groupId, index: 0, afterTabId: null },
      { apply: () => settle(false), refused: () => settle(false), asToday: () => settle(true) }
    )
    if (!sent) {
      settle(true)
    }
  }
  return {
    place: (scope: PlacementScope = null): void => {
      if (running || stopped) {
        return
      }
      if (!readBotsEnabled()) {
        // Selections go unwatched while bots are off.
        shown.clear()
        return
      }
      running = true
      try {
        placeBotHomeTabsOnce(store, scope, shown, moveToGroup)
      } finally {
        running = false
      }
    },
    stop: () => {
      stopped = true
      pending.clear()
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
    state.runtimeEnvironments !== previous.runtimeEnvironments ||
    selectBotsEnabled(state) !== selectBotsEnabled(previous) ||
    state.runtimeStatusByEnvironmentId !== previous.runtimeStatusByEnvironmentId
  )
}

/** Puts Home back after any change to tabs, groups or splits, whatever made it: drags, closes, restores, opens. */
export function installBotHomeTabPlacement(store: StoreApi<AppState> = useAppStore): () => void {
  const { place, stop } = createBotHomeTabPlacer(store)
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
  const stopOwnership = subscribeWindowOwnershipSnapshot(() => place())
  place()
  return () => {
    stop()
    stopStore()
    stopBots()
    stopOwnership()
  }
}

export function useBotHomeTabPlacement(): void {
  useEffect(() => installBotHomeTabPlacement(), [])
}
