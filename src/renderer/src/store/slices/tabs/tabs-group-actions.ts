import { clearPendingFrameDrawnFollow } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-follow-intent'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { TabSplitTarget, TabsSlice } from './tabs-slice-contract'
import { activeSurfacePatchMatchesState, buildActiveSurfacePatch } from './tabs-surface'
import type {
  TabGroup,
  TabGroupLayoutNode
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  buildSplitNode,
  collapseGroupLayout,
  replaceLeaf
} from '../../../../../shared/workspace-layout/tab-groups/tab-group-layout-tree'
import { balanceChangedGroupRuns } from '#shared/workspace-layout/tab-groups/tab-group-balance'
import { workspaceRootGroupId } from '../../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { insertTabIdIntoOrder } from '../../../../../shared/workspace-layout/tab-groups/tab-order'
import { resolveUnifiedTabCreatePlacement } from './tabs-create-placement'
import { ownsGlobalSelection } from '../../workspaces/selection/global-selection-owner'
import { replaceRecordEntries } from '../../record-transitions/keyed-record-transitions'
import {
  sendEmptyGroupClosed,
  sendEmptyGroupCreated
} from '@/runtime/workspace-layout/commands/empty-group-layout-owner'
import { isDesktopActiveTrackedBrowserPage } from '../browser/hosts/browser-host-state'
import type { AppState, AppStoreGet, AppStoreSet } from '../../types'

type SplitGroupState = Pick<
  TabsSlice,
  'groupsByWorktree' | 'layoutByWorktree' | 'activeGroupIdByWorktree'
> &
  Pick<AppState, 'settings'>

/** Places `newGroup` beside the target's source group; callers that fill it do so in the same update. */
export function insertSplitGroup(
  state: SplitGroupState,
  worktreeId: string,
  target: TabSplitTarget,
  newGroup: TabGroup
): Omit<SplitGroupState, 'settings'> {
  const split = splitGroupEntries(state, worktreeId, target, newGroup)
  return {
    groupsByWorktree: replaceRecordEntries(state.groupsByWorktree, [[worktreeId, split.groups]]),
    layoutByWorktree: replaceRecordEntries(state.layoutByWorktree, [[worktreeId, split.layout]]),
    activeGroupIdByWorktree:
      split.activeGroupId === null
        ? state.activeGroupIdByWorktree
        : replaceRecordEntries(state.activeGroupIdByWorktree, [[worktreeId, split.activeGroupId]])
  }
}

/** insertSplitGroup's values for its one worktree; a null active group id leaves the entry unwritten. */
export function splitGroupEntries(
  state: SplitGroupState,
  worktreeId: string,
  target: TabSplitTarget,
  newGroup: TabGroup
): { groups: TabGroup[]; layout: TabGroupLayoutNode; activeGroupId: string | null } {
  const { sourceGroupId, splitDirection } = target
  const currentLayout =
    state.layoutByWorktree[worktreeId] ?? ({ type: 'leaf', groupId: sourceGroupId } as const)
  const replacement = buildSplitNode(
    sourceGroupId,
    newGroup.id,
    splitDirection === 'left' || splitDirection === 'right' ? 'horizontal' : 'vertical',
    splitDirection === 'left' || splitDirection === 'up' ? 'first' : 'second'
  )
  const layout = replaceLeaf(currentLayout, sourceGroupId, replacement)
  return {
    groups: [...(state.groupsByWorktree[worktreeId] ?? []), newGroup],
    layout:
      state.settings?.terminalEqualizeSplits === false
        ? layout
        : balanceChangedGroupRuns(currentLayout, layout),
    activeGroupId: target.activate === false ? null : newGroup.id
  }
}

export function emptySplitGroup(worktreeId: string, groupId: string): TabGroup {
  return { id: groupId, worktreeId, activeTabId: null, tabOrder: [] }
}

export function createTabsGroupActions(
  set: AppStoreSet,
  get: AppStoreGet,
  invalidateGroupFocus: (worktreeId: string) => void
): Pick<
  TabsSlice,
  'ensureWorktreeRootGroup' | 'focusGroup' | 'closeEmptyGroup' | 'createEmptySplitGroup'
> {
  return {
    ensureWorktreeRootGroup: (worktreeId, orderSlot, options) => {
      const existingGroups = get().groupsByWorktree[worktreeId] ?? []
      if (!orderSlot && existingGroups.length > 0) {
        return get().activeGroupIdByWorktree[worktreeId] ?? existingGroups[0].id
      }

      // Main makes an open naming an unknown id a new group of this window, and refuses a hidden one.
      let groupId = options?.freshId ? createBrowserUuid() : workspaceRootGroupId(worktreeId)
      set((state) => {
        const groups = state.groupsByWorktree[worktreeId] ?? []
        const reserved =
          orderSlot && groups.find((group) => group.tabOrder.includes(orderSlot.tabId))
        if (reserved) {
          groupId = reserved.id
          return state
        }
        const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
        const placement = resolveUnifiedTabCreatePlacement({
          groups,
          tabs,
          activeGroupId: state.activeGroupIdByWorktree[worktreeId],
          targetGroupId: orderSlot?.targetGroupId,
          lookupWorktrees: () => []
        })
        const group =
          groups.find((entry) => entry.id === placement.groupId) ??
          groups[0] ??
          emptySplitGroup(worktreeId, groupId)
        groupId = group.id
        let tabOrder = group.tabOrder
        if (orderSlot) {
          const { tabId, precedingTabIds } = orderSlot
          const preceding = new Set(precedingTabIds)
          const anchor = tabOrder.findLast((id) => preceding.has(id))
          tabOrder = insertTabIdIntoOrder(tabOrder, tabs, tabId, false, anchor)
          if (!anchor && precedingTabIds.length === 0) {
            tabOrder.splice(tabOrder.indexOf(tabId), 1)
            const firstUnpinned = tabOrder.findIndex(
              (id) => !tabs.find((tab) => tab.id === id)?.isPinned
            )
            tabOrder.splice(firstUnpinned === -1 ? tabOrder.length : firstUnpinned, 0, tabId)
          }
        }
        // A new root and its first order member must become observable together.
        const nextGroup = { ...group, tabOrder }
        return {
          groupsByWorktree: replaceRecordEntries(state.groupsByWorktree, [
            [
              worktreeId,
              groups.length
                ? groups.map((entry) => (entry.id === groupId ? nextGroup : entry))
                : [nextGroup]
            ]
          ]),
          layoutByWorktree: replaceRecordEntries(state.layoutByWorktree, [
            [
              worktreeId,
              (orderSlot && state.layoutByWorktree[worktreeId]) || {
                type: 'leaf',
                groupId
              }
            ]
          ]),
          activeGroupIdByWorktree: groups.length
            ? state.activeGroupIdByWorktree
            : replaceRecordEntries(state.activeGroupIdByWorktree, [[worktreeId, groupId]])
        }
      })
      return groupId
    },

    focusGroup: (worktreeId, groupId) => {
      // DOM focus returning to the shown group is not navigation.
      if (get().activeGroupIdByWorktree[worktreeId] !== groupId) {
        clearPendingFrameDrawnFollow(worktreeId)
      }
      let changed = false
      set((state) => {
        const groupAlreadyFocused = state.activeGroupIdByWorktree[worktreeId] === groupId
        if (!groupAlreadyFocused) {
          invalidateGroupFocus(worktreeId)
        }
        const nextActiveGroupIdByWorktree = groupAlreadyFocused
          ? state.activeGroupIdByWorktree
          : replaceRecordEntries(state.activeGroupIdByWorktree, [[worktreeId, groupId]])
        // Only surface tabs of the active workspace; focusing an unseen group must not consume its bell.
        if (state.activeWorktreeId !== worktreeId) {
          if (groupAlreadyFocused) {
            return state
          }
          return {
            activeGroupIdByWorktree: nextActiveGroupIdByWorktree
          }
        }
        const activeSurfacePatch = buildActiveSurfacePatch(state, worktreeId, groupId)
        if (
          groupAlreadyFocused &&
          activeSurfacePatchMatchesState(state, worktreeId, activeSurfacePatch)
        ) {
          return state
        }
        changed = true
        return {
          ...(groupAlreadyFocused ? {} : { activeGroupIdByWorktree: nextActiveGroupIdByWorktree }),
          ...activeSurfacePatch
        }
      })
      if (!changed) {
        return
      }
      const next = get()
      if (
        next.activeWorktreeId !== worktreeId ||
        next.activeTabType !== 'browser' ||
        !next.activeBrowserTabId
      ) {
        return
      }
      const workspace = (next.browserTabsByWorktree[worktreeId] ?? []).find(
        (tab) => tab.id === next.activeBrowserTabId
      )
      const activePageId = workspace?.activePageId
      const activePage = activePageId
        ? (next.browserPagesByWorkspace[workspace.id] ?? []).find(
            (page) => page.id === activePageId
          )
        : undefined
      if (
        activePageId &&
        isDesktopActiveTrackedBrowserPage(
          next,
          worktreeId,
          activePageId,
          activePage?.browserRuntimeEnvironmentId
        ) &&
        typeof window !== 'undefined' &&
        window.api?.browser?.notifyActiveTabChanged
      ) {
        window.api.browser.notifyActiveTabChanged({ browserPageId: activePageId }).catch(() => {})
      }
    },

    closeEmptyGroup: (worktreeId, groupId, opts) => {
      const state = get()
      const group = (state.groupsByWorktree[worktreeId] ?? []).find(
        (candidate) => candidate.id === groupId
      )
      // Why: ownership is tab.groupId (what the strip draws); tabOrder can hold ghost, sibling-owned or missing ids.
      const ownsTab = (state.unifiedTabsByWorktree[worktreeId] ?? []).some(
        (tab) => tab.groupId === groupId
      )
      if (!group || ownsTab) {
        return false
      }
      set((current) => {
        const remainingGroups = (current.groupsByWorktree[worktreeId] ?? []).filter(
          (candidate) => candidate.id !== groupId
        )
        const collapsedState = collapseGroupLayout(
          current.layoutByWorktree,
          current.activeGroupIdByWorktree,
          worktreeId,
          groupId,
          remainingGroups[0]?.id ?? null,
          replaceRecordEntries,
          current.settings?.terminalEqualizeSplits !== false
        )
        const nextGroupsByWorktree = replaceRecordEntries(current.groupsByWorktree, [
          [worktreeId, remainingGroups]
        ])
        // Why: drop the dead group's recent-quick-command entry so the map can't grow unbounded as groups open/close.
        const { [groupId]: _droppedRecent, ...remainingRecent } =
          current.recentQuickCommandIdByGroup
        return {
          groupsByWorktree: nextGroupsByWorktree,
          layoutByWorktree: collapsedState.layoutByWorktree,
          activeGroupIdByWorktree: collapsedState.activeGroupIdByWorktree,
          recentQuickCommandIdByGroup: remainingRecent,
          ...(ownsGlobalSelection(current, worktreeId)
            ? buildActiveSurfacePatch(
                {
                  ...current,
                  groupsByWorktree: nextGroupsByWorktree,
                  layoutByWorktree: collapsedState.layoutByWorktree,
                  activeGroupIdByWorktree: collapsedState.activeGroupIdByWorktree
                },
                worktreeId,
                collapsedState.activeGroupIdByWorktree[worktreeId] ?? null
              )
            : {})
        }
      })
      if (!opts?.layoutOwnerHandled) {
        sendEmptyGroupClosed(get(), worktreeId, groupId)
      }
      return true
    },

    createEmptySplitGroup: (worktreeId, sourceGroupId, direction, opts) => {
      const existingGroups = get().groupsByWorktree[worktreeId] ?? []
      if (
        opts?.groupId &&
        (existingGroups.some((group) => group.id === opts.groupId) ||
          !existingGroups.some((group) => group.id === sourceGroupId))
      ) {
        return null
      }
      const newGroupId = opts?.groupId ?? createBrowserUuid()
      set((state) => ({
        ...insertSplitGroup(
          state,
          worktreeId,
          { sourceGroupId, splitDirection: direction, activate: opts?.activate },
          emptySplitGroup(worktreeId, newGroupId)
        ),
        ...(opts?.landing
          ? { splitLandingGroupIds: { ...state.splitLandingGroupIds, [newGroupId]: worktreeId } }
          : {})
      }))
      if (!opts?.layoutOwnerHandled) {
        sendEmptyGroupCreated(get(), worktreeId, newGroupId)
        get().recordFeatureInteraction?.('terminal-panes')
      }
      return newGroupId
    }
  }
}
