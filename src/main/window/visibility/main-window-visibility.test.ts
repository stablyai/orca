import { beforeEach, expect, it, vi } from 'vitest'
import type * as MainWindowVisibility from './main-window-visibility'

type Visibility = typeof MainWindowVisibility

// Module state: each test takes a fresh copy, as a fresh app launch would.
let visibility: Visibility
beforeEach(async () => {
  vi.resetModules()
  visibility = await import('./main-window-visibility')
})

function fakeWindow(visible: boolean, minimized = false) {
  const listeners = new Map<string, () => void>()
  return {
    visible,
    minimized,
    isDestroyed: () => false,
    isVisible: function () {
      return this.visible
    },
    isMinimized: function () {
      return this.minimized
    },
    on: (event: string, listener: () => void) => listeners.set(event, listener),
    emit: (event: string) => listeners.get(event)?.()
  }
}

function track(window: ReturnType<typeof fakeWindow>): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tracking reads only on
  const asWindow = window as unknown as Parameters<Visibility['trackMainWindowShown']>[0]
  visibility.trackMainWindowShown(asWindow)
}

it('does not count a window that reports visible but was never shown (a background launch)', () => {
  track(fakeWindow(true))
  expect(visibility.hasMainWindowBeenShown()).toBe(false)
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

it('treats a window as shown and visible only after real show while unhidden and unminimized', () => {
  const win = fakeWindow(true)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the visibility surface checked by isWindowShownAndVisible
  const asBrowserWindow = win as unknown as Parameters<Visibility['isWindowShownAndVisible']>[0]
  track(win)

  // Never-shown window reporting isVisible() === true (Windows quirk) stays non-visible.
  expect(visibility.isWindowShownAndVisible(asBrowserWindow)).toBe(false)

  win.emit('show')
  expect(visibility.isWindowShownAndVisible(asBrowserWindow)).toBe(true)

  // Occluded macOS windows emit 'hide' while remaining visible (isVisible() === true).
  win.emit('hide')
  expect(visibility.isWindowShownAndVisible(asBrowserWindow)).toBe(true)

  win.minimized = true
  win.emit('minimize')
  expect(visibility.isWindowShownAndVisible(asBrowserWindow)).toBe(false)

  win.minimized = false
  win.emit('restore')
  expect(visibility.isWindowShownAndVisible(asBrowserWindow)).toBe(true)

  win.visible = false
  win.emit('hide')
  expect(visibility.isWindowShownAndVisible(asBrowserWindow)).toBe(false)

  // A reopened second window starts unshown even though a prior window already showed.
  const second = fakeWindow(false)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the visibility surface checked by isWindowShownAndVisible
  const secondAsBrowserWindow = second as unknown as Parameters<
    Visibility['isWindowShownAndVisible']
  >[0]
  track(second)
  second.visible = true
  expect(visibility.isWindowShownAndVisible(secondAsBrowserWindow)).toBe(false)
  second.emit('show')
  expect(visibility.isWindowShownAndVisible(secondAsBrowserWindow)).toBe(true)
})
