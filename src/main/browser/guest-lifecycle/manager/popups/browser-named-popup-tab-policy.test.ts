import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrowserManager } from '../browser-manager'
import type { PopupOwnerContext } from '../../popups/browser-popup-ownership'
import { initializeBrowserProcessUserAgent } from '../../../identity/browser-process-user-agent'

const webContentsById = new Map<number, Electron.WebContents>()

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  WebContentsView: class {},
  app: { getPath: () => '/downloads', isReady: () => false, userAgentFallback: 'Chrome/140' },
  clipboard: { writeText: vi.fn() },
  shell: { openExternal: vi.fn() },
  Menu: { buildFromTemplate: vi.fn() },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  webContents: { fromId: (id: number) => webContentsById.get(id) ?? null }
}))

class TestBrowserManager extends BrowserManager {
  attachViewerStreamedPopup(popup: Electron.WebContents, owner: PopupOwnerContext): void {
    this.attachGuestPolicies(popup, owner)
    this.viewerStreamedPopupGuestIds.add(popup.id)
  }
}

type MockContents = Electron.WebContents & {
  send: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
}

function createMockContents(id: number, type: 'webview' | 'window'): MockContents {
  const emitter = new EventEmitter()
  Object.assign(emitter, {
    id,
    debugger: new EventEmitter(),
    mainFrame: { frameTreeNodeId: id },
    session: { id: 'session-1' },
    getType: () => type,
    getURL: () => 'https://example.com/',
    getTitle: () => '',
    getUserAgent: () => 'Chrome/140',
    setUserAgent: () => {},
    isDestroyed: () => false,
    isCrashed: () => false,
    isLoading: () => false,
    isLoadingMainFrame: () => false,
    isCurrentlyAudible: () => false,
    navigationHistory: {
      canGoBack: () => false,
      canGoForward: () => false,
      getAllEntries: () => [{ url: 'https://example.com/', title: '' }]
    },
    setWindowOpenHandler: () => {},
    send: vi.fn(),
    close: vi.fn()
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: popup policy routing only uses the WebContents members mocked above.
  const contents = emitter as unknown as MockContents
  webContentsById.set(id, contents)
  return contents
}

initializeBrowserProcessUserAgent('clean')

const manager = new TestBrowserManager()
const NAMED_REQUEST = {
  url: 'https://example.com/rooms/42',
  frameName: 'listing_42',
  disposition: 'foreground-tab',
  features: ''
}

afterEach(() => {
  vi.useRealTimers()
  manager.unregisterAll()
  manager.setOffscreenTabOpener(null)
  webContentsById.clear()
})

describe('BrowserManager named opener-less tab popup policy', () => {
  it('keeps viewer-streamed desktop popup descendants off host tabs even after credit is spent', () => {
    const renderer = createMockContents(900, 'window')
    const rootGuest = createMockContents(100, 'webview')
    const popupGuest = createMockContents(200, 'window')
    manager.attachGuestPolicies(rootGuest)
    manager.registerGuest({
      browserPageId: 'page-desktop',
      webContentsId: rootGuest.id,
      rendererWebContentsId: renderer.id
    })
    manager.attachViewerStreamedPopup(popupGuest, {
      browserTabId: 'page-desktop',
      rootGuestWebContentsId: rootGuest.id
    })

    expect(manager.openNewTabPopup(popupGuest, NAMED_REQUEST, null, null)).toBe(false)
    expect(renderer.send).not.toHaveBeenCalledWith(
      'browser:open-link-in-orca-tab',
      expect.anything()
    )
  })

  it('preserves 4500ms paired-viewer credit on delayed named offscreen opens but not unnamed opens', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-20T00:00:00Z'))
    // Instantiate after fake timers so BrowserPageInputCredit captures the mocked Date.now.
    const timedManager = new TestBrowserManager()
    const opener = vi.fn()
    timedManager.setOffscreenTabOpener(opener)
    try {
      const guest = createMockContents(300, 'window')
      timedManager.registerOffscreenGuest({
        browserPageId: 'page-offscreen',
        worktreeId: 'wt-1',
        webContentsId: guest.id
      })

      await timedManager.runPageCommand(
        'page-offscreen',
        { kind: 'paired-device', deviceId: 'dev-1' },
        async () => {
          timedManager.creditPageInput(guest.id)
        }
      )
      vi.advanceTimersByTime(1500)
      expect(timedManager.openNewTabPopup(guest, NAMED_REQUEST, null, null)).toBe(true)
      expect(opener).toHaveBeenLastCalledWith(
        expect.objectContaining({
          worktreeId: 'wt-1',
          url: 'https://example.com/rooms/42',
          pairedDeviceId: 'dev-1'
        })
      )

      await timedManager.runPageCommand(
        'page-offscreen',
        { kind: 'paired-device', deviceId: 'dev-1' },
        async () => {
          timedManager.creditPageInput(guest.id)
        }
      )
      vi.advanceTimersByTime(1500)
      expect(
        timedManager.openNewTabPopup(guest, { ...NAMED_REQUEST, frameName: '_blank' }, null, null)
      ).toBe(true)
      expect(opener).toHaveBeenLastCalledWith(
        expect.objectContaining({
          worktreeId: 'wt-1',
          url: 'https://example.com/rooms/42',
          pairedDeviceId: null
        })
      )
    } finally {
      timedManager.unregisterAll()
      timedManager.setOffscreenTabOpener(null)
    }
  })

  it('declines named opener-less conversion when an offscreen guest has no tab destination', () => {
    const opener = vi.fn()
    manager.setOffscreenTabOpener(opener)
    const noWorkspaceGuest = createMockContents(400, 'window')
    manager.registerOffscreenGuest({
      browserPageId: 'page-no-wt',
      webContentsId: noWorkspaceGuest.id
    })
    expect(manager.openNewTabPopup(noWorkspaceGuest, NAMED_REQUEST, null, null)).toBe(false)
    expect(opener).not.toHaveBeenCalled()

    manager.setOffscreenTabOpener(null)
    const workspaceGuest = createMockContents(401, 'window')
    manager.registerOffscreenGuest({
      browserPageId: 'page-no-opener',
      worktreeId: 'wt-2',
      webContentsId: workspaceGuest.id
    })
    expect(manager.openNewTabPopup(workspaceGuest, NAMED_REQUEST, null, null)).toBe(false)
  })

  it('opens named opener-less links as tabs on a normal desktop page', () => {
    const renderer = createMockContents(901, 'window')
    const rootGuest = createMockContents(101, 'webview')
    manager.attachGuestPolicies(rootGuest)
    manager.registerGuest({
      browserPageId: 'page-normal',
      webContentsId: rootGuest.id,
      rendererWebContentsId: renderer.id
    })

    expect(manager.openNewTabPopup(rootGuest, NAMED_REQUEST, null, null)).toBe(true)
    expect(renderer.send).toHaveBeenCalledWith('browser:open-link-in-orca-tab', {
      browserPageId: 'page-normal',
      url: 'https://example.com/rooms/42'
    })
  })
})
