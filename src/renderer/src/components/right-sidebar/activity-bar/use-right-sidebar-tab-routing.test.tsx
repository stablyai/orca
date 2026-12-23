// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { makeVisiblePendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation.test-fixture'
import type { ActivityBarItem } from './activity-bar-buttons'
import {
  useRightSidebarTabRouting,
  useRightSidebarTabSelection
} from './use-right-sidebar-tab-routing'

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

function mountRouting(
  visibleItems: ActivityBarItem[],
  isBotPage = false
): (items: ActivityBarItem[]) => void {
  const { rerender } = renderHook(
    (items: ActivityBarItem[]) =>
      useRightSidebarTabRouting({
        visibleItems: items,
        activeFolderWorkspaceKey: null,
        pluginSystemEnabled: false,
        pluginFetchStatus: 'ready',
        installedPluginTabKeys: new Set(),
        isBotPage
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

it('opens a bot page on the first tab in the saved bot order', () => {
  act(() =>
    useAppStore.setState({
      rightSidebarTab: 'bot-activity',
      activityBarBotOrder: ['explorer', 'bot-activity']
    })
  )
  const visibleItems = [item('bot-activity'), item('explorer')]
  const { result: loading } = renderHook(() =>
    useRightSidebarTabSelection({
      visibleItems,
      activeFolderWorkspaceKey: null,
      pluginSystemEnabled: false,
      pluginFetchStatus: 'ready',
      installedPluginTabKeys: new Set(),
      isBotPage: true
    })
  )
  expect(loading.current.effectiveTab).toBe('explorer')
  mountRouting(visibleItems, true)
  expect(published()).toBe(loading.current.effectiveTab)
})

it('keeps an explicitly opened hidden panel selected', () => {
  const panel = { ...item('plugin:acme.test/panel'), pluginKey: 'acme.test' }
  act(() =>
    useAppStore.setState({
      rightSidebarTab: 'plugin:acme.test/panel',
      activityBarHidden: ['plugin:acme.test/panel'],
      activityBarOrder: ['explorer', 'plugin:acme.test/panel']
    })
  )
  mountRouting([item('explorer'), panel])
  expect(published()).toBe('plugin:acme.test/panel')
})

it('leaves a hidden panel out of the ordered fallback', () => {
  const panel = { ...item('plugin:acme.test/panel'), pluginKey: 'acme.test' }
  act(() =>
    useAppStore.setState({
      rightSidebarTab: 'ports',
      activityBarHidden: ['plugin:acme.test/panel'],
      activityBarOrder: ['plugin:acme.test/panel', 'explorer']
    })
  )
  mountRouting([item('explorer'), panel])
  expect(published()).toBe('explorer')
})

it('restores a hidden panel remembered in another folder without choosing it as a fallback', () => {
  const panel = { ...item('plugin:acme.test/panel'), pluginKey: 'acme.test' }
  const tabs = [item('explorer'), panel]
  act(() =>
    useAppStore.setState({
      rightSidebarTab: 'explorer',
      activityBarHidden: [panel.id],
      activityBarOrder: [panel.id, 'explorer']
    })
  )
  const { rerender } = renderHook(
    ({ folder, visibleItems }: { folder: string; visibleItems: ActivityBarItem[] }) =>
      useRightSidebarTabRouting({
        visibleItems,
        activeFolderWorkspaceKey: folder,
        pluginSystemEnabled: true,
        pluginFetchStatus: 'ready',
        installedPluginTabKeys: new Set([panel.id]),
        isBotPage: false
      }),
    { initialProps: { folder: 'A', visibleItems: tabs } }
  )

  act(() => appStoreActions.setRightSidebarTab(panel.id))
  expect(published()).toBe(panel.id)
  rerender({ folder: 'B', visibleItems: tabs })
  act(() => appStoreActions.setRightSidebarTab('explorer'))
  expect(published()).toBe('explorer')

  rerender({ folder: 'A', visibleItems: tabs })
  expect(published()).toBe(panel.id)
  rerender({ folder: 'A', visibleItems: [tabs[0]] })
  expect(published()).toBe('explorer')
})
