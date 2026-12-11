import type { TabsSlice, TabsSliceGet } from './tabs-slice-contract'
import { floatingGroupIdOf } from '../../../../../shared/floating-tab-group'
import { canOfferWorktreeFloatingPanel } from '@/components/worktree-floating-panel/worktree-floating-panel-availability'

/** The panel's visible tab when "Move Tab to Split" can carry it into the main layout. */
export function dockableWorktreeFloatingTabId(
  state: Pick<TabsSlice, 'groupsByWorktree' | 'unifiedTabsByWorktree'>,
  worktreeId: string
): string | null {
  const tabId = state.groupsByWorktree[worktreeId]?.find(
    (group) => group.floating === true
  )?.activeTabId
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find((entry) => entry.id === tabId)
  // shortcut: a browser guest is re-created when its slot changes overlay layer, which reloads the
  // page; keep browsers in the panel until the guest can move between layers.
  return tab && tab.contentType !== 'browser' ? tab.id : null
}

/** The workspace floating panel's actions, composed from the generic tab actions. */
export function createTabsFloatingPanelActions(
  get: TabsSliceGet
): Pick<
  TabsSlice,
  | 'toggleWorktreeFloatingPanel'
  | 'moveWorktreeFloatingTabToSplit'
  | 'moveTabToWorktreeFloatingPanel'
  | 'openTerminalInWorktreeFloatingPanel'
> {
  return {
    toggleWorktreeFloatingPanel: (worktreeId) => {
      const state = get()
      if (floatingGroupIdOf(state.groupsByWorktree[worktreeId]) !== null) {
        state.setWorktreeFloatingPanelOpen(
          worktreeId,
          state.worktreeFloatingPanelOpenByWorktree[worktreeId] !== true
        )
        return
      }
      if (!canOfferWorktreeFloatingPanel(state, worktreeId)) {
        return
      }
      const sourceGroupId = state.ensureWorktreeRootGroup(worktreeId)
      state.createTab(worktreeId, undefined, undefined, {
        activate: false,
        split: { sourceGroupId, splitDirection: 'right', floating: true }
      })
      state.setWorktreeFloatingPanelOpen(worktreeId, true)
    },

    moveWorktreeFloatingTabToSplit: (worktreeId) => {
      const state = get()
      const groups = state.groupsByWorktree[worktreeId] ?? []
      const tabId = dockableWorktreeFloatingTabId(state, worktreeId)
      const mainGroups = groups.filter((group) => group.floating !== true)
      const target =
        mainGroups.find((group) => group.id === state.activeGroupIdByWorktree[worktreeId]) ??
        mainGroups[0]
      if (!tabId || !target) {
        return false
      }
      // An empty main group would sit beside the tab as a blank column, so the tab fills it instead.
      const moved =
        target.tabOrder.length === 0
          ? state.moveUnifiedTabToGroup(tabId, target.id, {
              activate: true,
              acrossFloatingPanel: true
            })
          : state.dropUnifiedTab(
              tabId,
              { groupId: target.id, splitDirection: 'right' },
              { acrossFloatingPanel: true }
            )
      if (moved) {
        state.setWorktreeFloatingPanelOpen(worktreeId, false)
      }
      return moved
    },

    moveTabToWorktreeFloatingPanel: (worktreeId, tabId) => {
      const state = get()
      const tab = state.unifiedTabsByWorktree[worktreeId]?.find((entry) => entry.id === tabId)
      const existingGroupId = floatingGroupIdOf(state.groupsByWorktree[worktreeId])
      if (
        !tab ||
        tab.groupId === existingGroupId ||
        // A stale group id would leave a new floating group behind with nothing moved into it.
        !state.groupsByWorktree[worktreeId]?.some((group) => group.id === tab.groupId) ||
        !canOfferWorktreeFloatingPanel(state, worktreeId)
      ) {
        return false
      }
      const floatingGroupId =
        existingGroupId ??
        state.createEmptySplitGroup(worktreeId, tab.groupId, 'right', {
          activate: false,
          floating: true
        })
      if (
        !floatingGroupId ||
        !state.moveUnifiedTabToGroup(tabId, floatingGroupId, { acrossFloatingPanel: true })
      ) {
        return false
      }
      get().activateTab(tabId, { worktreeId })
      return true
    },

    openTerminalInWorktreeFloatingPanel: (worktreeId, command) => {
      const state = get()
      if (!canOfferWorktreeFloatingPanel(state, worktreeId)) {
        return null
      }
      const floatingGroupId = floatingGroupIdOf(state.groupsByWorktree[worktreeId])
      const pendingStartup = { command }
      const tab =
        floatingGroupId !== null
          ? state.createTab(worktreeId, floatingGroupId, undefined, { pendingStartup })
          : state.createTab(worktreeId, undefined, undefined, {
              activate: false,
              pendingStartup,
              split: {
                sourceGroupId: state.ensureWorktreeRootGroup(worktreeId),
                splitDirection: 'right',
                floating: true
              }
            })
      state.setWorktreeFloatingPanelOpen(worktreeId, true)
      return tab.id
    }
  }
}
