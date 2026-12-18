// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { createPageToggleHandlers } from './page-toggle-handlers'

// Invariant: a plugin replacement may run the built-in page toggle later. That call chooses open or
// close from the view at that moment, and it leaves a page the user opened after the keypress.

const initial = useAppStore.getState()

beforeEach(() => {
  useAppStore.setState(initial, true)
})
afterEach(() => {
  useAppStore.setState(initial, true)
})

function deferredBuiltIn(capturedView: 'terminal' | 'automations' = 'terminal'): () => void {
  let builtIn: (() => void) | undefined
  const handled = createPageToggleHandlers(
    capturedView,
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

it('does not change a page opened after the keypress', () => {
  useAppStore.setState({ activeView: 'terminal' })
  const openLater = deferredBuiltIn()
  useAppStore.setState({ activeView: 'tasks' })
  openLater()
  expect(useAppStore.getState().activeView).toBe('tasks')

  useAppStore.setState({ activeView: 'automations', previousViewBeforeAutomations: 'terminal' })
  const closeLater = deferredBuiltIn('automations')
  useAppStore.setState({ activeView: 'tasks' })
  closeLater()
  expect(useAppStore.getState().activeView).toBe('tasks')
})

it('opens and then closes when two deferred fallbacks run', () => {
  useAppStore.setState({ activeView: 'terminal' })
  const first = deferredBuiltIn()
  const second = deferredBuiltIn()
  first()
  expect(useAppStore.getState().activeView).toBe('automations')
  second()
  expect(useAppStore.getState().activeView).toBe('terminal')
})
