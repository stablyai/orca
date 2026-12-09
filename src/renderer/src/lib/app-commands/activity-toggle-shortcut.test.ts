// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { runActivityToggleShortcut } from './activity-toggle-shortcut'

// Invariant: the chord is a real toggle wherever the workspace sidebar is visible, including rail-off pages;
// a rail page that hides the list keeps its return-to-terminal path instead of toggling an invisible body.

const initial = useAppStore.getState()
const claim = (_actionId: unknown, run: () => void): boolean => {
  run()
  return true
}

function setUp(activeView: 'terminal' | 'tasks', railOn: boolean): void {
  useAppStore.setState({
    settings: {
      ...(initial.settings ?? getDefaultSettings('/fixture-home')),
      experimentalAppRail: railOn
    },
    activeView,
    sidebarOpen: true,
    sidebarBody: 'workspaces'
  })
}

beforeEach(() => {
  useAppStore.setState(initial, true)
})
afterEach(() => {
  useAppStore.setState(initial, true)
})

it('toggles the Activity body in place on a rail-off page and returns to the terminal from a rail page', () => {
  setUp('tasks', false)
  const press = (): void => {
    expect(runActivityToggleShortcut(useAppStore.getState().activeView, claim)).toBe(true)
  }
  press()
  expect(useAppStore.getState()).toMatchObject({ activeView: 'tasks', sidebarBody: 'agents' })
  press()
  expect(useAppStore.getState()).toMatchObject({ activeView: 'tasks', sidebarBody: 'workspaces' })

  setUp('tasks', true)
  press()
  expect(useAppStore.getState()).toMatchObject({ activeView: 'terminal', sidebarBody: 'agents' })
  press()
  expect(useAppStore.getState()).toMatchObject({
    activeView: 'terminal',
    sidebarBody: 'workspaces'
  })
})
