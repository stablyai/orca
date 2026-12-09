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

function track(window: ReturnType<typeof fakeWindow>): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tracking reads only isDestroyed, isVisible and on
  const asWindow = window as unknown as Parameters<Visibility['trackMainWindowShown']>[0]
  visibility.trackMainWindowShown(asWindow)
}

it('counts a window a slow startup showed before its listeners attached', () => {
  expect(visibility.hasMainWindowBeenShown()).toBe(false)
  track(fakeWindow(true))
  expect(visibility.hasMainWindowBeenShown()).toBe(true)
})

it('counts a focused window as shown, but not a created one', () => {
  const window = fakeWindow(false)
  track(window)
  expect(visibility.hasMainWindowBeenShown()).toBe(false)
  window.emit('focus')
  expect(visibility.hasMainWindowBeenShown()).toBe(true)
})

it.each(['show', 'restore'])('counts a never-visible window shown by a %s event', (event) => {
  const window = fakeWindow(false)
  track(window)
  expect(visibility.hasMainWindowBeenShown()).toBe(false)
  window.emit(event)
  expect(visibility.hasMainWindowBeenShown()).toBe(true)
})

it('counts a show notified to subscribers', () => {
  visibility.notifyMainWindowBecameVisible()
  expect(visibility.hasMainWindowBeenShown()).toBe(true)
})
