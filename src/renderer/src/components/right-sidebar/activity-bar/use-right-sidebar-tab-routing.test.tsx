// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeVisiblePendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation.test-fixture'
import type { ActivityBarItem } from './activity-bar-buttons'
import type { RightSidebarActivityItems } from './use-right-sidebar-activity-items'
import { useRightSidebarTabRouting } from './use-right-sidebar-tab-routing'

const initial = useAppStore.getState()
afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
})

const item = (id: ActivityBarItem['id']): ActivityBarItem => ({
  id,
  title: id,
  icon: () => null,
  shortcut: ''
})
const WORKSPACE_TABS = [item('explorer'), item('ports')]
const CREATION_TABS = [item('explorer')]

function mountRouting(visibleItems: ActivityBarItem[]): (items: ActivityBarItem[]) => void {
  const { rerender } = renderHook(
    (items: ActivityBarItem[]) =>
      useRightSidebarTabRouting({
        visibleItems: items,
        activeFolderWorkspaceKey: null,
        pluginSystemEnabled: false,
        pluginFetchStatus: 'ready',
        installedPluginTabKeys: new Set(),
        showsHomeTab: false,
        isGroupHome: false,
        groupMembers: []
      }),
    { initialProps: visibleItems }
  )
  return rerender
}

function setCreationShown(shown: boolean): void {
  act(() =>
    useAppStore.setState({
      activeView: 'terminal',
      pendingWorktreeCreations: { c1: makeVisiblePendingWorktreeCreation('c1') },
      activePendingCreationId: shown ? 'c1' : null
    })
  )
}

const published = (): string | null => useAppStore.getState().rightSidebarEffectiveTab

it('keeps the tab published before creation instead of the creation strip fallback', () => {
  useAppStore.setState({ rightSidebarTab: 'ports' })
  const rerender = mountRouting(WORKSPACE_TABS)
  expect(published()).toBe('ports')

  setCreationShown(true)
  rerender(CREATION_TABS)
  expect(published()).toBe('ports')

  setCreationShown(false)
  rerender(WORKSPACE_TABS)
  expect(published()).toBe('ports')
})

it('publishes nothing when mounted during creation, then the shown tab once it ends', () => {
  useAppStore.setState({ rightSidebarTab: 'ports' })
  setCreationShown(true)
  mountRouting(CREATION_TABS)
  expect(published()).toBeNull()

  setCreationShown(false)
  expect(published()).toBe('explorer')
})

const insights = 'plugin:sample.insights/summary'
const notes = 'plugin:sample.notes/list'

function groupTabs(key: string, ...plugins: ActivityBarItem['id'][]): RightSidebarActivityItems {
  return {
    activeFolderWorkspaceKey: key,
    visibleItems: [item('bot-activity'), ...plugins.map(item)],
    pluginSystemEnabled: true,
    pluginFetchStatus: 'ready',
    installedPluginTabKeys: new Set(plugins),
    showsHomeTab: true,
    isGroupHome: true,
    groupMembers: []
  }
}

it('cleans an uninstalled global route without replacing another group selection', () => {
  const group = groupTabs('folder:b', insights, notes)
  const { result, rerender } = renderHook(useRightSidebarTabRouting, { initialProps: group })
  act(() => result.current.selectActivityTab(insights, false))
  rerender(groupTabs('folder:a', insights, notes))
  act(() => result.current.selectActivityTab(notes, false))
  rerender(group)
  expect(published()).toBe(insights)
  expect(useAppStore.getState().rightSidebarTab).toBe(notes)

  rerender(groupTabs('folder:b', insights))
  expect(useAppStore.getState().rightSidebarTab).toBe('explorer')
  expect(published()).toBe(insights)
})
