import { useCallback, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store/index'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { toVisibleTabType } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { resolveFloatingWorkspaceSurfaceModel } from './floating-workspace-surface-model'
import {
  activateFloatingWorkspaceCyclableTab,
  getFloatingWorkspaceVisibleTabs
} from './floating-workspace-terminal-actions'

const worktreeId = FLOATING_TERMINAL_WORKTREE_ID

export function useFloatingWorkspaceChromeModel(open: boolean) {
  const surface = useAppStore(useShallow(resolveFloatingWorkspaceSurfaceModel))
  const groupId = surface.kind === 'workspace' ? surface.focusedGroupId : undefined
  const { group, tabs, terminals, browsers, files } = useAppStore(
    useShallow((state) => ({
      group: open
        ? state.groupsByWorktree[worktreeId]?.find((entry) => entry.id === groupId)
        : undefined,
      tabs: open ? state.unifiedTabsByWorktree[worktreeId] : undefined,
      terminals: open ? state.tabsByWorktree[worktreeId] : undefined,
      browsers: open ? state.browserTabsByWorktree[worktreeId] : undefined,
      files: open && groupId ? state.openFiles : undefined
    }))
  )
  const groupTabs = useMemo(
    () => tabs?.filter((tab) => tab.groupId === groupId) ?? [],
    [tabs, groupId]
  )
  const activeTab = groupTabs.find((tab) => tab.id === group?.activeTabId) ?? null
  const visibleTabs = useMemo(
    () =>
      group ? getFloatingWorkspaceVisibleTabs(group, groupTabs, terminals, browsers, files) : [],
    [group, groupTabs, terminals, browsers, files]
  )
  const visibleFloatingTabOrder = useMemo(
    () => visibleTabs.map((tab) => tab.tabId ?? tab.id),
    [visibleTabs]
  )
  const activateFloatingItem = useCallback(
    (tabId: string) => {
      const item = visibleTabs.find((tab) => tab.tabId === tabId)
      if (item) {
        activateFloatingWorkspaceCyclableTab(useAppStore.getState(), item)
      }
    },
    [visibleTabs]
  )

  return {
    surface,
    groupId,
    groupTabs,
    activeTab,
    activeTerminalId: activeTab?.contentType === 'terminal' ? activeTab.entityId : null,
    activeTabType: activeTab ? toVisibleTabType(activeTab.contentType) : 'editor',
    activeClosableTab:
      activeTab && visibleFloatingTabOrder.includes(activeTab.id) ? activeTab : null,
    hasVisibleFloatingTabs: surface.kind === 'workspace',
    visibleFloatingTabOrder,
    activateFloatingItem
  }
}

export type FloatingWorkspaceChromeModel = ReturnType<typeof useFloatingWorkspaceChromeModel>
