// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isOrcaRailName } from '@/components/plugins/rail-pages/orca-rail-names'
import { TooltipProvider } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { setPluginPageRoute } from '@/store/plugins/navigation/plugin-page-route'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { PluginHostListEntry } from '../../../../shared/plugins/plugin-list-entry'
import type * as AppRailMoreMenu from './AppRailMoreMenu'

const rail = vi.hoisted(() => ({ capacity: Number.POSITIVE_INFINITY }))

// happy-dom lays nothing out, so the measured slot count is driven directly.
vi.mock('./AppRailMoreMenu', async (importActual) => ({
  ...(await importActual<typeof AppRailMoreMenu>()),
  useAppRailSlotCapacity: () => rail.capacity
}))

import { AppRail } from './AppRail'

const pluginWithPage = (name: string): PluginHostListEntry => ({
  pluginKey: `acme.${name}`,
  consentFingerprint: 'test',
  name,
  version: '1.0.0',
  publisher: 'acme',
  status: 'idle',
  needsReconsent: false,
  isDev: false,
  official: false,
  bundled: false,
  capabilities: [],
  panels: [{ id: 'home', title: 'Home', tabKey: `plugin:acme.${name}/home`, page: true }],
  commands: [],
  hasWorker: false,
  restarts: 0
})
const ONE = pluginWithPage('one')
const TWO = pluginWithPage('two')

const setPlugins = (plugins: PluginHostListEntry[]): void =>
  act(() => usePluginPanelsStore.getState().setPlugins(plugins))

beforeEach(() => {
  // Focus recovery runs in a requestAnimationFrame; fake timers drive it without waiting on the clock.
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame']
  })
  rail.capacity = Number.POSITIVE_INFINITY
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home/test'),
      experimentalAppRail: true,
      pluginSystemEnabled: true
    },
    activeView: 'tasks'
  })
  setPlugins([ONE, TWO])
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  useAppStore.setState(useAppStore.getInitialState(), true)
  usePluginPanelsStore.setState(usePluginPanelsStore.getInitialState(), true)
  setPluginPageRoute(null)
})

const railView = (): React.JSX.Element => (
  <TooltipProvider>
    <AppRail listVisible />
  </TooltipProvider>
)
const item = (id: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-app-rail-item="${id}"]`)

async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50)
  })
}

it('keeps focus on the rail when the plugin of the focused button is turned off', async () => {
  render(railView())
  act(() => item('plugin:acme.one/home')?.focus())
  setPlugins([{ ...ONE, status: 'disabled' }, TWO])
  await settle()
  expect(item('plugin:acme.one/home')).toBeNull()
  expect(document.activeElement).toBe(item('customize'))
})

it('moves focus to More when the focused plugin button folds into it', async () => {
  act(() =>
    useAppStore.setState((state) => ({
      settings: state.settings && { ...state.settings, showTasksButton: false }
    }))
  )
  render(railView())
  rail.capacity = document.querySelectorAll('[data-app-rail-item]').length
  act(() => item('plugin:acme.two/home')?.focus())
  // Showing a page of Orca's own takes the slot.
  act(() =>
    useAppStore.setState((state) => ({
      settings: state.settings && { ...state.settings, showTasksButton: true }
    }))
  )
  await settle()
  expect(item('plugin:acme.two/home')).toBeNull()
  expect(document.activeElement).toBe(item('more'))
})

it("makes the open page's button the rail's tab stop, or More when it is folded", () => {
  useAppStore.setState({ activeView: 'plugins' })
  setPluginPageRoute('plugin:acme.two/home')
  const tabStops = (): (string | null)[] =>
    [...document.querySelectorAll('[data-app-rail-item][tabindex="0"]')].map((button) =>
      button.getAttribute('data-app-rail-item')
    )
  const { rerender } = render(railView())
  expect(tabStops()).toEqual(['plugin:acme.two/home'])
  rail.capacity = 3
  rerender(railView())
  expect(tabStops()).toEqual(['more'])
})

it("names the plugin when a page would read as one of Orca's own entries", () => {
  const tasks = pluginWithPage('tasks')
  setPlugins([{ ...tasks, name: 'TASKS', panels: [{ ...tasks.panels[0]!, title: 'Tasks' }] }, ONE])
  render(railView())
  expect(item('tasks')?.getAttribute('aria-label')).toBe('Tasks')
  expect(item('plugin:acme.tasks/home')?.getAttribute('aria-label')).toBe('Tasks (acme.tasks)')
  expect(item('plugin:acme.one/home')?.getAttribute('aria-label')).toBe('one: Home')
})

it("knows the name of each of the rail's own buttons", () => {
  // On Workspaces and signed out, the rail also shows Workspace board, Reveal current and Settings.
  useAppStore.setState({ activeView: 'terminal', sidebarBody: 'workspaces', sidebarOpen: true })
  setPlugins([])
  const { rerender } = render(railView())
  const unknown = (): string[] =>
    [...document.querySelectorAll('[data-app-rail-item]')]
      // Reveal current adds why it is off to its name.
      .map((button) => button.getAttribute('aria-label')?.split('. ')[0] ?? '')
      .filter((label) => !isOrcaRailName(label, translate))
  expect(item('workspaceBoard')).not.toBeNull()
  expect(unknown()).toEqual([])
  rail.capacity = 4
  rerender(railView())
  expect(item('more')).not.toBeNull()
  expect(unknown()).toEqual([])
})
