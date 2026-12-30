import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('./browser-navigation-error', () => ({
  browserNavigationError: (error: Error) => error
}))
import { waitForBrowserGuestLoad } from './browser-guest-load'

class FakeGuest extends EventEmitter {
  destroyed = false
  loading = true
  readyState = 'interactive'
  isDestroyed() { return this.destroyed }
  isLoadingMainFrame() { return this.loading }
  executeJavaScript() { return Promise.resolve(this.readyState) }
}

afterEach(() => vi.useRealTimers())

it('resolves when a main-frame image keeps the page loading after DOMContentLoaded', async () => {
  vi.useFakeTimers()
  const guest = new FakeGuest()
  let settled = false
  void waitForBrowserGuestLoad(guest as never).then(() => {
    settled = true
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(settled).toBe(true)
})

it('resolves at dom-ready when a navigation was started', async () => {
  vi.useFakeTimers()
  const guest = new FakeGuest()
  let settled = false
  const pending = waitForBrowserGuestLoad(guest as never, () => new Promise(() => {}))
  void pending.then(() => {
    settled = true
  })
  guest.emit('dom-ready')
  await vi.advanceTimersByTimeAsync(0)
  expect(settled).toBe(true)
})
