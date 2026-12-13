import { Window } from 'happy-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { BROWSER_GUEST_WINDOW_CLOSE_CHANNEL } from '../../../shared/browser/guest-lifecycle/browser-guest-window-close'
import {
  installBrowserWindowCloseGuard,
  PRELOAD_BROWSER_GUEST_WINDOW_CLOSE_CHANNEL
} from './browser-window-close-installation'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('keeps the preload close channel in sync with the shared constant', () => {
  expect(PRELOAD_BROWSER_GUEST_WINDOW_CLOSE_CHANNEL).toBe(BROWSER_GUEST_WINDOW_CLOSE_CHANNEL)
})

it('routes window.close to Orca and lets strict page code reassign it', () => {
  const page = new Window()
  vi.stubGlobal('window', page)
  const requestClose = vi.fn()
  installBrowserWindowCloseGuard(requestClose)
  page.close()
  expect(requestClose).toHaveBeenCalledTimes(1)

  const pageShim = (): void => {}
  // dsbridge-style boot code; this module is strict like any ES-module page.
  page.close = pageShim
  expect(page.close).toBe(pageShim)
  expect(Reflect.deleteProperty(page, 'close')).toBe(false)
})
