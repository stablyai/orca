// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { createPageToggleHandlers } from './page-toggle-handlers'

// Invariant: the built-in page toggle is decided at the keypress, but a plugin replacement may run it
// later. That late call still opens or closes the page, and it does not leave Settings.

const initial = useAppStore.getState()

beforeEach(() => {
  useAppStore.setState(initial, true)
})
afterEach(() => {
  useAppStore.setState(initial, true)
})

function deferredBuiltIn(): () => void {
  let builtIn: (() => void) | undefined
  const handled = createPageToggleHandlers(
    'terminal',
    () => useAppStore.getState(),
    (_id, run) => {
      builtIn = run
      return true
    }
  ).find(([id]) => id === 'view.automations')?.[1]()
  if (!handled || !builtIn) {
    throw new Error('view.automations did not claim a built-in')
  }
  return builtIn
}

it('runs a deferred page toggle unless Settings is open', () => {
  useAppStore.setState({ activeView: 'terminal' })
  deferredBuiltIn()()
  expect(useAppStore.getState().activeView).toBe('automations')

  useAppStore.setState({ activeView: 'terminal' })
  const leaveSettings = deferredBuiltIn()
  useAppStore.setState({ activeView: 'settings' })
  leaveSettings()
  expect(useAppStore.getState().activeView).toBe('settings')
})
