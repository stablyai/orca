import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { installBrowserGuestUnloadPolicy } from './navigation/browser-guest-unload-policy'
import {
  prepareBrowserPageAttach,
  admitBrowserPageAttach,
  associateBrowserPageAttach,
  startBrowserPageAttach,
  waitForBrowserPageReady,
  reserveBrowserPageDiscard,
  closeBrowserMemoryPage,
  claimBrowserMemoryPage,
  retainBrowserMemoryPageForAgent
} from './browser-page-memory'

const { caller, throttle } = vi.hoisted(() => ({
  caller: { agent: false },
  throttle: vi.fn(() => vi.fn())
}))
vi.mock('../../runtime/rpc/callers/active-call', () => ({
  getActiveRpcCaller: () => ({ kind: caller.agent ? 'local-cli' : 'desktop' })
}))
vi.mock('../../window/visibility/renderer-publication-throttle', () => ({
  rendererPublicationThrottle: { acquire: throttle }
}))
vi.mock('./manager/registration/browser-guest-discard-protection', () => ({
  readBrowserGuestDiscardProtection: () => ({ protection: 'discardable' }),
  refreshBrowserGuestDiscardProtection: async () => true,
  noteBrowserGuestFormData: () => {}
}))
function startNavigation(guest: Electron.WebContents, url = 'https://example.test/b'): void {
  guest.emit('did-start-navigation', { url, isSameDocument: false, isMainFrame: true })
}
const pageId = 'memory-page'
afterEach(() => {
  closeBrowserMemoryPage(pageId)
  vi.useRealTimers()
  caller.agent = false
  throttle.mockClear()
})
function attach(
  id: number,
  partition = 'persist:profile',
  url = 'https://example.test/b',
  entries = [
    { url: 'https://example.test/a', title: 'A', pageState: 'fixture-opaque-state' },
    { url: 'https://example.test/b', title: 'B', pageState: 'fixture-opaque-state' }
  ],
  marker = prepareBrowserPageAttach(pageId, 99, partition, url)
) {
  admitBrowserPageAttach(marker, 99, partition)
  let finishLoad: () => void = () => {}
  let failLoad: (error: Error) => void = () => {}
  const load = new Promise<void>((resolve, reject) => {
    finishLoad = resolve
    failLoad = reject
  })
  let destroyed = false
  let unloadStarted = false
  const events = new EventEmitter()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deterministic native event and load fixture.
  const guest = Object.assign(events, {
    id,
    hostWebContents: { id: 99 },
    getType: () => 'webview',
    getURL: () => url,
    isDestroyed: () => destroyed,
    isLoading: () => false,
    isLoadingMainFrame: () => false,
    isDevToolsOpened: () => false,
    debugger: { isAttached: () => false },
    loadURL: vi.fn(() => load),
    navigationHistory: {
      getAllEntries: () => entries,
      getEntryAtIndex: () => ({ pageState: 'BAAAACgAAAA=' }),
      getActiveIndex: () => 1,
      restore: vi.fn(() => load)
    },
    close: ({ waitForBeforeUnload }: { waitForBeforeUnload?: boolean } = {}) => {
      if (waitForBeforeUnload) {
        unloadStarted = true
        events.emit('-before-unload-fired', { preventDefault: () => {} }, true)
        return
      }
      events.emit('close')
      destroyed = true
      events.emit('destroyed')
    }
  }) as unknown as Electron.WebContents
  associateBrowserPageAttach(guest)
  installBrowserGuestUnloadPolicy(guest)
  startBrowserPageAttach(guest)
  startNavigation(guest)
  const resolveLoad = finishLoad
  return {
    guest,
    get unloadStarted() {
      return unloadStarted
    },
    finishLoad: () => {
      guest.emit('did-navigate', {}, 'https://example.test/b')
      guest.emit('did-finish-load')
      resolveLoad()
    },
    settleLoad: resolveLoad,
    failLoad,
    marker
  }
}

it('delivers the authorized private attach once and strips native history before cold restore', async () => {
  const raw = 'https://kagi.com/search?q=one&token=attach-secret'
  const first = attach(81, 'persist:profile', raw, [
    { url: 'https://example.test/a', title: 'A', pageState: 'opaque-referrer' },
    { url: raw, title: raw, pageState: 'opaque-private-state' }
  ])
  expect(first.guest.loadURL).toHaveBeenCalledWith(raw)
  first.finishLoad()
  await waitForBrowserPageReady(pageId, first.guest)
  expect(await reserveBrowserPageDiscard(pageId, first.guest)).toBe(true)
  const second = attach(82)
  expect(second.guest.navigationHistory.restore).toHaveBeenCalledWith({
    entries: [
      { url: 'https://example.test/a', title: 'A' },
      { url: 'https://kagi.com/search?q=one', title: 'https://kagi.com/search?q=one' }
    ],
    index: 1
  })
  second.finishLoad()
  await waitForBrowserPageReady(pageId, second.guest)
})

it('expires an unmounted private attach without replaying its bearer and rejects other owners', async () => {
  vi.useFakeTimers()
  const marker = prepareBrowserPageAttach(
    pageId,
    99,
    'persist:profile',
    'https://kagi.com/search?q=one&token=expired-secret'
  )
  expect(() => admitBrowserPageAttach(marker, 100, 'persist:profile')).toThrow(
    'Invalid browser page attach'
  )
  expect(() => admitBrowserPageAttach(marker, 99, 'persist:other')).toThrow(
    'Invalid browser page attach'
  )
  vi.advanceTimersByTime(300_001)
  const cold = attach(83, 'persist:profile', '', undefined, marker)
  expect(cold.guest.loadURL).toHaveBeenCalledWith('https://kagi.com/search?q=one')
  cold.finishLoad()
  await waitForBrowserPageReady(pageId, cold.guest)
})

it('returns a safe private attach failure while keeping ordinary load diagnostics', async () => {
  const raw = 'https://kagi.com/search?q=one&token=error-secret'
  const first = attach(84, 'persist:profile', raw)
  const pending = waitForBrowserPageReady(pageId, first.guest)
  first.failLoad(Object.assign(new Error(`ERR_FAILED ${raw}`), { url: raw }))
  await expect(pending).rejects.toThrow('Private navigation failed.')
})

it('keeps the guest alive when beforeunload prevents discard', async () => {
  const first = attach(85)
  first.finishLoad()
  await waitForBrowserPageReady(pageId, first.guest)
  const preventEvent = { defaultPrevented: false, preventDefault: vi.fn() }
  first.guest.close = vi.fn(() => {
    first.guest.emit('will-prevent-unload', preventEvent)
    first.guest.emit('-before-unload-fired', { preventDefault: vi.fn() }, false)
  })

  expect(await reserveBrowserPageDiscard(pageId, first.guest)).toBe(false)
  expect(first.guest.close).toHaveBeenCalledWith({ waitForBeforeUnload: true })
  expect(preventEvent.preventDefault).not.toHaveBeenCalled()
  expect(first.guest.isDestroyed()).toBe(false)
})

it('aborts an in-flight discard probe when the page closes explicitly', async () => {
  const first = attach(86)
  first.finishLoad()
  await waitForBrowserPageReady(pageId, first.guest)
  first.guest.close = vi.fn()

  const pending = reserveBrowserPageDiscard(pageId, first.guest)
  closeBrowserMemoryPage(pageId)

  expect(await pending).toBe(false)
})

it('invalidates the restore snapshot on navigation during the frame refresh', async () => {
  const { guest, finishLoad } = attach(89)
  finishLoad()
  await waitForBrowserPageReady(pageId, guest)
  const sameDocument = reserveBrowserPageDiscard(pageId, guest)
  guest.emit('did-navigate-in-page', {}, 'https://example.test/b#changed', true)
  expect(await sameDocument).toBe(false)

  const newDocument = reserveBrowserPageDiscard(pageId, guest)
  startNavigation(guest, 'https://example.test/c')
  guest.emit('did-navigate', {}, 'https://example.test/c')
  expect(await newDocument).toBe(false)
  expect(guest.isDestroyed()).toBe(false)
})

it('does not run beforeunload if admission or ownership changed during refresh', async () => {
  const page = attach(90)
  const { guest } = page
  page.finishLoad()
  await waitForBrowserPageReady(pageId, guest)
  let hidden = true
  const shown = reserveBrowserPageDiscard(pageId, guest, () => hidden)
  hidden = false
  expect(await shown).toBe(false)

  const claimed = reserveBrowserPageDiscard(pageId, guest)
  const release = claimBrowserMemoryPage(pageId, 'operation')
  expect(await claimed).toBe(false)
  release()
  expect(page.unloadStarted).toBe(false)
})

it('lets Memory Saver free an agent page once the agent has left it alone', async () => {
  const first = attach(87)
  first.finishLoad()
  await waitForBrowserPageReady(pageId, first.guest)
  vi.useFakeTimers()
  caller.agent = true
  retainBrowserMemoryPageForAgent(pageId)
  caller.agent = false
  const releaseThrottle = throttle.mock.results[0]?.value
  expect(await reserveBrowserPageDiscard(pageId, first.guest)).toBe(false)

  vi.advanceTimersByTime(30 * 60_000)

  expect(releaseThrottle).toHaveBeenCalledOnce()
  expect(await reserveBrowserPageDiscard(pageId, first.guest)).toBe(true)
})

it('keeps the agent hold alive while an operation runs and expires it afterward', async () => {
  const first = attach(88)
  first.finishLoad()
  await waitForBrowserPageReady(pageId, first.guest)
  vi.useFakeTimers()
  caller.agent = true

  const releaseOp = claimBrowserMemoryPage(pageId, 'operation')
  retainBrowserMemoryPageForAgent(pageId)
  caller.agent = false
  vi.advanceTimersByTime(60 * 60_000)
  expect(await reserveBrowserPageDiscard(pageId, first.guest)).toBe(false)

  releaseOp()
  vi.advanceTimersByTime(30 * 60_000 - 1)
  expect(await reserveBrowserPageDiscard(pageId, first.guest)).toBe(false)

  vi.advanceTimersByTime(1)
  expect(await reserveBrowserPageDiscard(pageId, first.guest)).toBe(true)
})
