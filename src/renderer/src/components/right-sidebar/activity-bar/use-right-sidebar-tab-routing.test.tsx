// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeVisiblePendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation.test-fixture'
import type { ActivityBarItem } from './activity-bar-buttons'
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
  mountRouting([item('bot-activity'), item('explorer')], true)
  expect(published()).toBe('explorer')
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
