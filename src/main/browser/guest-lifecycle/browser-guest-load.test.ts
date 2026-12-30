import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
const pageState = vi.hoisted(() => ({ pages: new Map<string, Record<string, unknown>>() }))
vi.mock('./browser-navigation-error', () => ({
  browserNavigationError: (error: Error) => error
}))
vi.mock('./browser-page-memory-state', () => ({ pages: pageState.pages }))
vi.mock('../cdp/debugger/electron-debugger-lease', () => ({
  acquireElectronDebugger: (guest: {
    leaseAcquired: number
    leaseReleased: number
    debuggerAttached: boolean
  }) => {
    guest.leaseAcquired++
    guest.debuggerAttached = true
    return {
      release: () => {
        guest.leaseReleased++
        guest.debuggerAttached = false
      }
    }
  }
}))
import { waitForBrowserGuestLoad } from './browser-guest-load'
import { observeBrowserPageHistoryRestore } from './browser-page-history-restore'

class FakeGuest extends EventEmitter {
  destroyed = false
  loading = true
  readyState = 'interactive'
  waitingForResponse = false
  debuggerAttached = true
  leaseAcquired = 0
  leaseReleased = 0
  isDestroyed() { return this.destroyed }
  isLoadingMainFrame() { return this.loading }
  isWaitingForResponse() { return this.waitingForResponse }
  // Held by Electron until did-stop-loading while the main frame is still loading.
  executeJavaScript() {
    return new Promise((resolve) => this.once('did-stop-loading', () => resolve(this.readyState)))
  }
  debugger = {
    isAttached: () => this.debuggerAttached,
    sendCommand: async (method: string, params: { expression?: string }) => {
      if (method !== 'Runtime.evaluate' || params.expression !== 'document.readyState') {
        throw new Error(`unexpected CDP command ${method}`)
      }
      return { result: { value: this.readyState } }
    }
  }
}

afterEach(() => {
  vi.useRealTimers()
  pageState.pages.clear()
})

it('resolves when a main-frame image keeps the page loading after DOMContentLoaded', async () => {
  vi.useFakeTimers()
  const guest = new FakeGuest()
  let settled = false
  void waitForBrowserGuestLoad(guest as never).then(() => {
    settled = true
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(settled).toBe(true)
  expect(guest.executeJavaScript).toBeDefined()
})

it('resolves at dom-ready when a navigation was started', async () => {
  vi.useFakeTimers()
  const guest = new FakeGuest()
  let settled = false
  const pending = waitForBrowserGuestLoad(guest as never, () => new Promise(() => {}))
  void pending.then(() => {
    settled = true
  })
  guest.emit('did-navigate')
  guest.emit('dom-ready')
  await vi.advanceTimersByTimeAsync(0)
  expect(settled).toBe(true)
})

it('does not probe the old document while the requested navigation waits for its response', async () => {
  vi.useFakeTimers()
  const guest = new FakeGuest()
  guest.waitingForResponse = true
  guest.readyState = 'complete'
  let settled = false
  void waitForBrowserGuestLoad(guest as never).then(() => {
    settled = true
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(settled).toBe(false)
  guest.waitingForResponse = false
  guest.readyState = 'interactive'
  guest.emit('did-navigate')
  guest.emit('dom-ready')
  await vi.advanceTimersByTimeAsync(0)
  expect(settled).toBe(true)
})

it('acquires a debugger lease for the probe and releases it when the wait ends', async () => {
  vi.useFakeTimers()
  const guest = new FakeGuest()
  guest.debuggerAttached = false
  let settled = false
  void waitForBrowserGuestLoad(guest as never).then(() => {
    settled = true
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(settled).toBe(true)
  expect(guest.leaseAcquired).toBe(1)
  expect(guest.leaseReleased).toBe(1)
})

it('ignores a probe reply that arrives after a new navigation starts', async () => {
  vi.useFakeTimers()
  const guest = new FakeGuest()
  const reply = Promise.withResolvers<Record<string, unknown>>()
  const sendCommand = guest.debugger.sendCommand
  guest.debugger.sendCommand = (method: string, params: { expression?: string }) => {
    void sendCommand(method, params)
    return reply.promise
  }
  let settled = false
  void waitForBrowserGuestLoad(guest as never).then(() => {
    settled = true
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(settled).toBe(false)
  guest.waitingForResponse = true
  guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  reply.resolve({ result: { value: 'complete' } })
  await vi.advanceTimersByTimeAsync(0)
  expect(settled).toBe(false)
  guest.waitingForResponse = false
  guest.emit('did-navigate')
  guest.emit('dom-ready')
  await vi.advanceTimersByTimeAsync(0)
  expect(settled).toBe(true)
})

it('ignores an old-document probe reply after the new navigation commits', async () => {
  vi.useFakeTimers()
  const guest = new FakeGuest()
  const reply = Promise.withResolvers<Record<string, unknown>>()
  const sendCommand = guest.debugger.sendCommand
  guest.debugger.sendCommand = (method: string, params: { expression?: string }) => {
    void sendCommand(method, params)
    return reply.promise
  }
  let settled = false
  void waitForBrowserGuestLoad(guest as never).then(() => {
    settled = true
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(settled).toBe(false)
  guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  guest.waitingForResponse = false
  guest.emit('did-navigate')
  reply.resolve({ result: { value: 'complete' } })
  await vi.advanceTimersByTimeAsync(0)
  expect(settled).toBe(false)
  guest.emit('dom-ready')
  await vi.advanceTimersByTimeAsync(0)
  expect(settled).toBe(true)
})

it('treats a committed dom-ready restore as a successful saved-history restore', () => {
  const guest = new FakeGuest()
  const snapshot = { entries: [{ url: 'https://example.test', title: 'Example' }], index: 0 }
  const page = { history: snapshot, guest }
  pageState.pages.set('page-1', page)
  observeBrowserPageHistoryRestore('page-1', page, guest as never)
  guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  guest.emit('did-navigate')
  guest.emit('dom-ready')
  expect(page.history).toBeNull()
})

it('keeps saved history when the restore fails before dom-ready', () => {
  const guest = new FakeGuest()
  const snapshot = { entries: [{ url: 'https://example.test', title: 'Example' }], index: 0 }
  const page = { history: snapshot, guest }
  pageState.pages.set('page-1', page)
  observeBrowserPageHistoryRestore('page-1', page, guest as never)
  guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  guest.emit('did-navigate')
  guest.emit('did-fail-load', undefined, -2, 'net error', 'https://example.test', true)
  expect(page.history).toBe(snapshot)
})
