import { beforeEach, expect, it, vi } from 'vitest'
import type * as MainWindowVisibility from './main-window-visibility'

type Visibility = typeof MainWindowVisibility

// Module state: each test takes a fresh copy, as a fresh app launch would.
let visibility: Visibility
beforeEach(async () => {
  vi.resetModules()
  visibility = await import('./main-window-visibility')
})

function fakeWindow(visible: boolean) {
  const listeners = new Map<string, () => void>()
  return {
    isDestroyed: () => false,
    isVisible: () => visible,
    on: (event: string, listener: () => void) => listeners.set(event, listener),
    emit: (event: string) => listeners.get(event)?.()
  }
}

it('counts a window a slow startup showed before its listeners attached', () => {
  expect(visibility.hasMainWindowBeenShown()).toBe(false)
  visibility.trackMainWindowShown(fakeWindow(true))
  expect(visibility.hasMainWindowBeenShown()).toBe(true)
})

it('counts a focused window as shown, but not a created one', () => {
  const window = fakeWindow(false)
  visibility.trackMainWindowShown(window)
  expect(visibility.hasMainWindowBeenShown()).toBe(false)
  window.emit('focus')
  expect(visibility.hasMainWindowBeenShown()).toBe(true)
})

it('counts a show or restore', () => {
  visibility.notifyMainWindowBecameVisible()
  expect(visibility.hasMainWindowBeenShown()).toBe(true)
})
