import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BrowserManager } from '../browser-manager'
import { initializeBrowserProcessUserAgent } from '../../../identity/browser-process-user-agent'

const guestsById = new Map<number, Electron.WebContents>()

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  WebContentsView: class {},
  app: { getPath: () => '/downloads', isReady: () => false, userAgentFallback: 'Chrome/140' },
  clipboard: { writeText: vi.fn() },
  shell: { openExternal: vi.fn() },
  Menu: { buildFromTemplate: vi.fn() },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  webContents: { fromId: (id: number) => guestsById.get(id) ?? null }
}))

initializeBrowserProcessUserAgent('clean')

function createMockGuest(id: number) {
  let currentUrl = 'https://example.com'
  const emitter = new EventEmitter()
  const guest = Object.assign(emitter, {
    id,
    debugger: new EventEmitter(),
    mainFrame: { frameTreeNodeId: 1, url: currentUrl, isDestroyed: () => false },
    session: { id: 'session-1' },
    getType: () => 'webview',
    getURL: () => currentUrl,
    setURL: (next: string) => {
      currentUrl = next
    },
    getTitle: () => 'Example',
    getUserAgent: () => 'Chrome/140',
    setUserAgent: () => {},
    isDestroyed: () => false,
    isCrashed: () => false,
    isLoading: () => false,
    isLoadingMainFrame: () => false,
    isCurrentlyAudible: () => false,
    isAudioMuted: () => false,
    setAudioMuted: () => {},
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    setWindowOpenHandler: () => {},
    send: () => {}
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: policy attachment and registration read only the WebContents members mocked above.
  const typed = guest as unknown as Electron.WebContents & { setURL: (next: string) => void }
  guestsById.set(id, typed)
  return typed
}

let manager: BrowserManager
let guest: Electron.WebContents & { setURL: (next: string) => void }

beforeEach(() => {
  guestsById.clear()
  guest = createMockGuest(100)
  manager = new BrowserManager()
  manager.registerOffscreenGuest({ browserPageId: 'page-1', webContentsId: guest.id })
})

afterEach(() => {
  manager.unregisterAll()
  guestsById.clear()
})

it('tracks committed main-frame HTTP status across hash changes, SPA route changes, aborts, failures, and non-HTTP commits', () => {
  expect(manager.getBrowserPageHttpStatus('page-1')).toBeNull()

  guest.setURL('https://example.com/private')
  guest.emit('did-navigate', {}, 'https://example.com/private', 404, 'Not Found')
  expect(manager.getBrowserPageHttpStatus('page-1')).toBe(404)

  // Fragment changes and provisional/aborted loads keep the committed document's HTTP status.
  guest.setURL('https://example.com/private#top')
  guest.emit('did-start-navigation', {}, 'https://example.com/private#top', true, true)
  guest.emit('did-navigate-in-page', {}, 'https://example.com/private#top', true)
  guest.emit('did-start-navigation', {}, 'https://example.com/download', false, true)
  guest.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://example.com/download', true)
  expect(manager.getBrowserPageHttpStatus('page-1')).toBe(404)

  // Same-document SPA route changes to another path must not carry the previous path's 404.
  guest.setURL('https://example.com/dashboard')
  guest.emit('did-navigate-in-page', {}, 'https://example.com/dashboard', true)
  expect(manager.getBrowserPageHttpStatus('page-1')).toBeNull()

  // Returning in-page to the committed path restores it; subframe failures must not clear it.
  guest.setURL('https://example.com/private')
  guest.emit('did-navigate-in-page', {}, 'https://example.com/private', true)
  guest.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://sub.invalid/', false)
  expect(manager.getBrowserPageHttpStatus('page-1')).toBe(404)

  // Real main-frame load failures and non-HTTP commits clear the status.
  guest.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://offline.invalid/', true)
  expect(manager.getBrowserPageHttpStatus('page-1')).toBeNull()

  guest.setURL('https://example.com/ok')
  guest.emit('did-navigate', {}, 'https://example.com/ok', 200, 'OK')
  expect(manager.getBrowserPageHttpStatus('page-1')).toBe(200)
  guest.setURL('about:blank')
  guest.emit('did-navigate', {}, 'about:blank', -1, '')
  expect(manager.getBrowserPageHttpStatus('page-1')).toBeNull()
})

it('releases per-guest HTTP status entries on guest teardown across repeated lifecycles', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: inspect per-entity retention map directly to verify zero leaks after teardown.
  const internals = manager as unknown as { httpStatusByGuestId: Map<number, unknown> }

  for (let i = 0; i < 20; i += 1) {
    const id = 200 + i
    const pageId = `ephemeral-${i}`
    const g = createMockGuest(id)
    manager.registerOffscreenGuest({ browserPageId: pageId, webContentsId: id })
    g.setURL('https://example.com/missing')
    g.emit('did-navigate', {}, 'https://example.com/missing', 404, 'Not Found')
    manager.unregisterGuest(pageId, 'page-closed')
  }

  expect(internals.httpStatusByGuestId.size).toBe(0)
})
