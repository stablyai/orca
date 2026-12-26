import { useAppStore } from '../../../store/index'
import { readHomeBotLookup } from '@/components/bots/bot-home-tab-order'
import { findBotHomeTab } from '@/components/tab-bar/model/pinned-home-tab'
import { getActiveTabNavOrder } from '@/lib/workspace/tabs/order/group-tab-order'
import { collectTabGroupLayoutGroupIds } from '../../../../../shared/workspace-layout/tab-groups/tab-group-moves'
import type { TypeCyclableTab } from '@/lib/workspace/tabs/tab-type-cycle'
import type { KeybindingActionId, KeybindingContext } from '../../../../../shared/keybindings/types'

type AppStoreState = ReturnType<typeof useAppStore.getState>

export type GroupTabs = { groupId: string; tabs: readonly TypeCyclableTab[] }
export type GroupTabStep = { groupId: string; tab: TypeCyclableTab }

/**
 * The tab after (or before) `at` when tab switching runs through every pane of the workspace in
 * reading order: past a pane's last tab comes the next pane's first, wrapping after the last pane.
 * `type` keeps only tabs of that type; null when there is nowhere else to go.
 */
export function stepTabAcrossGroups(
  groups: readonly GroupTabs[],
  at: { groupId: string; tabId: string | null },
  direction: number,
  type: TypeCyclableTab['type'] | null
): GroupTabStep | null {
  const flat = groups.flatMap(({ groupId, tabs }) =>
    tabs.filter((tab) => type === null || tab.type === type).map((tab) => ({ groupId, tab }))
  )
  const index = flat.findIndex(
    (entry) => entry.groupId === at.groupId && entry.tab.tabId === at.tabId
  )
  if (index === -1 || flat.length < 2) {
    return null
  }
  return flat[(index + (direction > 0 ? 1 : -1) + flat.length) % flat.length]
}

/** The pane after (or before) `groupId` in reading order, wrapping; null with one pane. */
export function stepGroup(
  groupIds: readonly string[],
  groupId: string,
  direction: number
): string | null {
  const index = groupIds.indexOf(groupId)
  if (index === -1 || groupIds.length < 2) {
    return null
  }
  return groupIds[(index + (direction > 0 ? 1 : -1) + groupIds.length) % groupIds.length]
}

export function tabSwitchingCrossesSplits(state: AppStoreState = useAppStore.getState()): boolean {
  return state.settings?.tabSwitchAcrossSplits === true
}

/** The workspace's panes in reading order: a split's first side (left, top) before its second. */
function orderedGroupIds(state: AppStoreState, worktreeId: string): string[] {
  return [...collectTabGroupLayoutGroupIds(state.layoutByWorktree[worktreeId])]
}

function groupTabs(state: AppStoreState, worktreeId: string, groupId: string): GroupTabs {
  const refs = getActiveTabNavOrder(state, worktreeId, { groupId })
  // As the tab bar draws it: a bot's Home first, wherever its pane stores it.
  const homeBotFor = readHomeBotLookup(worktreeId)
  const tabsById = new Map((state.unifiedTabsByWorktree[worktreeId] ?? []).map((t) => [t.id, t]))
  const home = homeBotFor
    ? findBotHomeTab(
        refs.flatMap((ref) => (ref.tabId ? (tabsById.get(ref.tabId) ?? []) : [])),
        homeBotFor
      )
    : undefined
  const homeRef = home ? refs.find((ref) => ref.tabId === home.id) : undefined
  return { groupId, tabs: homeRef ? [homeRef, ...refs.filter((ref) => ref !== homeRef)] : refs }
}

/** Tab switching that runs on into the neighbouring pane; false leaves the pane's own cycling. */
export function switchTabAcrossGroups(
  direction: number,
  type: TypeCyclableTab['type'] | null,
  activate: (store: AppStoreState, next: TypeCyclableTab) => void
): boolean {
  const state = useAppStore.getState()
  const worktreeId = state.activeWorktreeId
  if (!worktreeId || !tabSwitchingCrossesSplits(state)) {
    return false
  }
  const groupIds = orderedGroupIds(state, worktreeId)
  const activeGroupId = state.activeGroupIdByWorktree[worktreeId]
  if (groupIds.length < 2 || !activeGroupId) {
    return false
  }
  const activeTabId =
    (state.groupsByWorktree[worktreeId] ?? []).find((group) => group.id === activeGroupId)
      ?.activeTabId ?? null
  const next = stepTabAcrossGroups(
    groupIds.map((groupId) => groupTabs(state, worktreeId, groupId)),
    { groupId: activeGroupId, tabId: activeTabId },
    direction,
    type
  )
  if (!next) {
    return false
  }
  if (next.groupId !== activeGroupId) {
    state.focusGroup(worktreeId, next.groupId)
  }
  activate(useAppStore.getState(), next.tab)
  return true
}

/** Focuses the neighbouring pane's active tab, wrapping; false with one pane or the setting off.
 *  `reveal` puts keyboard focus in that tab's surface, which a pane switch alone does not move. */
export function focusAdjacentTabGroup(
  direction: number,
  reveal?: (tab: { contentType: string; entityId: string }, direction: number) => void
): boolean {
  const state = useAppStore.getState()
  const worktreeId = state.activeWorktreeId
  const activeGroupId = worktreeId ? state.activeGroupIdByWorktree[worktreeId] : undefined
  if (!worktreeId || !activeGroupId || !tabSwitchingCrossesSplits(state)) {
    return false
  }
  const next = stepGroup(orderedGroupIds(state, worktreeId), activeGroupId, direction)
  if (!next) {
    return false
  }
  state.focusGroup(worktreeId, next)
  const activeTabId = state.groupsByWorktree[worktreeId]?.find(
    (group) => group.id === next
  )?.activeTabId
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find((entry) => entry.id === activeTabId)
  if (tab) {
    reveal?.(tab, direction)
  }
  return true
}

/** Whether a pane chord moves between panes: outside a terminal (which steps through its own split
 *  first) and a code editor (indent), with the setting on, and only when there is another pane to go
 *  to, so otherwise the key does what it did before. */
export function paneChordDirection(input: {
  inTerminal: boolean
  inCodeEditor: boolean
  settingOn: boolean
  paneCount: number
  next: boolean
  previous: boolean
}): 1 | -1 | null {
  if (input.inTerminal || input.inCodeEditor || !input.settingOn || input.paneCount < 2) {
    return null
  }
  return input.next ? 1 : input.previous ? -1 : null
}

/** {@link paneChordDirection} for a key press in the active workspace. */
export function acrossSplitsPaneDirection(
  event: KeyboardEvent,
  context: KeybindingContext,
  matchesAsTerminal: (actionId: KeybindingActionId) => boolean
): 1 | -1 | null {
  const state = useAppStore.getState()
  const worktreeId = state.activeWorktreeId
  return paneChordDirection({
    inTerminal: context === 'terminal',
    inCodeEditor: event.target instanceof Element && !!event.target.closest('.monaco-editor'),
    settingOn: tabSwitchingCrossesSplits(state),
    paneCount: worktreeId ? orderedGroupIds(state, worktreeId).length : 0,
    next: matchesAsTerminal('terminal.focusNextPane'),
    previous: matchesAsTerminal('terminal.focusPreviousPane')
  })
}
