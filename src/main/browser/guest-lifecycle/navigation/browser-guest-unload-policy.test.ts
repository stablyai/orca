import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BROWSER_GUEST_PROTECTION_CHALLENGE,
  BROWSER_GUEST_PROTECTION_REPORT
} from '../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import {
  installBrowserGuestDiscardProtection,
  readBrowserGuestDiscardProtection,
  setBrowserGuestSemanticVisibility
} from '../manager/registration/browser-guest-discard-protection'
import {
  admitBrowserPageAttach,
  associateBrowserPageAttach,
  closeBrowserMemoryPage,
  discardBrowserPage,
  prepareBrowserPageAttach,
  startBrowserPageAttach,
  waitForBrowserPageReady
} from '../browser-page-memory'
import { createBrowserGuestUnloadPolicyHandler } from './browser-guest-unload-policy'

vi.mock('../../../runtime/rpc/callers/active-call', () => ({
  getActiveRpcCaller: () => ({ kind: 'desktop' })
}))
vi.mock('../../../window/visibility/renderer-publication-throttle', () => ({
  rendererPublicationThrottle: { acquire: vi.fn(() => vi.fn()) }
}))

type UnloadGuestFixture = {
  guest: Electron.WebContents
  closeCalls: Electron.CloseOpts[]
  setBeforeUnloadBlocks: (blocks: boolean) => void
  finishLoad: () => void
  dispose: () => void
}

function createUnloadGuestFixture(pageId: string, id: number): UnloadGuestFixture {
  const url = 'https://example.test/editor'
  const marker = prepareBrowserPageAttach(pageId, 99, 'persist:profile', url)
  admitBrowserPageAttach(marker, 99, 'persist:profile')

  let finishLoadPromise: () => void = () => {}
  const load = new Promise<void>((resolve) => {
    finishLoadPromise = resolve
  })
  let destroyed = false
  let beforeUnloadBlocks = false
  const closeCalls: Electron.CloseOpts[] = []
  const events = new EventEmitter()
  let latestChallenge: string | null = null

  const mainFrame = {
    frames: [] as unknown[],
    send: (channel: string, payload: unknown) => {
      if (channel === BROWSER_GUEST_PROTECTION_CHALLENGE && typeof payload === 'string') {
        latestChallenge = payload
      }
    }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deterministic WebContents fixture exercising real unload and protection logic.
  const guest = Object.assign(events, {
    id,
    hostWebContents: { id: 99 },
    mainFrame,
    session: {},
    getType: () => 'webview',
    getURL: () => url,
    isDestroyed: () => destroyed,
    isCrashed: () => false,
    isLoading: () => false,
    isLoadingMainFrame: () => false,
    isCurrentlyAudible: () => false,
    isBeingCaptured: () => false,
    isDevToolsOpened: () => false,
    debugger: { isAttached: () => false },
    loadURL: vi.fn(() => load),
    navigationHistory: {
      getAllEntries: () => [
        { url: 'https://example.test/home', title: 'Home', pageState: 'opaque' },
        { url, title: 'Editor', pageState: 'opaque' }
      ],
      getEntryAtIndex: () => ({ pageState: 'BAAAACgAAAA=' }),
      getActiveIndex: () => 1,
      restore: vi.fn(() => load)
    },
    close: (opts?: Electron.CloseOpts) => {
      closeCalls.push(opts ?? { waitForBeforeUnload: false })
      if (opts?.waitForBeforeUnload && beforeUnloadBlocks) {
        queueMicrotask(() => {
          let defaultPrevented = false
          const event = {
            preventDefault: () => {
              defaultPrevented = true
            }
          }
          events.emit('will-prevent-unload', event)
          if (defaultPrevented) {
            destroyed = true
            events.emit('destroyed')
          }
        })
        return
      }
      queueMicrotask(() => {
        destroyed = true
        events.emit('destroyed')
      })
    }
  }) as unknown as Electron.WebContents

  associateBrowserPageAttach(guest)
  const disposeProtection = installBrowserGuestDiscardProtection(guest, () => {})
  const unloadPolicyHandler = createBrowserGuestUnloadPolicyHandler(guest)
  guest.on('will-prevent-unload', unloadPolicyHandler)
  startBrowserPageAttach(guest)
  guest.emit('did-start-navigation', { url, isSameDocument: false, isMainFrame: true })

  return {
    guest,
    closeCalls,
    setBeforeUnloadBlocks: (blocks: boolean) => {
      beforeUnloadBlocks = blocks
    },
    finishLoad: () => {
      guest.emit('did-navigate', {}, url)
      guest.emit('dom-ready')
      guest.emit('did-finish-load')
      if (latestChallenge) {
        guest.emit(
          'ipc-message',
          { sender: guest, senderFrame: mainFrame },
          BROWSER_GUEST_PROTECTION_REPORT,
          {
            generation: latestChallenge,
            dirty: false,
            pictureInPicture: false,
            contentType: 'text/html'
          }
        )
      }
      finishLoadPromise()
    },
    dispose: () => {
      guest.off('will-prevent-unload', unloadPolicyHandler)
      disposeProtection()
    }
  }
}

const activePageIds = new Set<string>()
const disposers: Array<() => void> = []

afterEach(() => {
  while (disposers.length > 0) {
    disposers.pop()?.()
  }
  for (const pageId of activePageIds) {
    closeBrowserMemoryPage(pageId)
  }
  activePageIds.clear()
})

describe('Memory Saver beforeunload discard protection', () => {
  it('keeps a hidden page with beforeunload loaded and protected until it becomes visible or navigates', async () => {
    const pageId = 'unload-protected-page'
    activePageIds.add(pageId)
    const fixture = createUnloadGuestFixture(pageId, 501)
    disposers.push(fixture.dispose)

    fixture.finishLoad()
    await waitForBrowserPageReady(pageId, fixture.guest)
    setBrowserGuestSemanticVisibility(fixture.guest, false)
    fixture.setBeforeUnloadBlocks(true)

    expect(readBrowserGuestDiscardProtection(fixture.guest)).toEqual({
      webContentsId: 501,
      protection: 'discardable',
      reason: 'clean'
    })

    // Memory Saver tries waitForBeforeUnload: true; will-prevent-unload keeps the page loaded.
    await expect(discardBrowserPage(pageId, fixture.guest)).resolves.toBe(false)
    expect(fixture.closeCalls).toEqual([{ waitForBeforeUnload: true }])
    expect(fixture.guest.isDestroyed()).toBe(false)
    expect(readBrowserGuestDiscardProtection(fixture.guest)).toEqual({
      webContentsId: 501,
      protection: 'protected',
      reason: 'beforeunload'
    })

    // While hidden and protected, a second discard attempt does not even re-probe beforeunload.
    await expect(discardBrowserPage(pageId, fixture.guest)).resolves.toBe(false)
    expect(fixture.closeCalls).toHaveLength(1)

    // Ordinary user navigation outside Memory Saver still allows leaving the page.
    let ordinaryPrevented = false
    fixture.guest.emit('will-prevent-unload', {
      preventDefault: () => {
        ordinaryPrevented = true
      }
    })
    expect(ordinaryPrevented).toBe(true)

    // Becoming visible clears unload protection so a later hide can re-evaluate it.
    setBrowserGuestSemanticVisibility(fixture.guest, true)
    expect(readBrowserGuestDiscardProtection(fixture.guest)).toEqual({
      webContentsId: 501,
      protection: 'discardable',
      reason: 'clean'
    })

    // Re-hiding with beforeunload still active protects it again, and navigation clears it too.
    setBrowserGuestSemanticVisibility(fixture.guest, false)
    await expect(discardBrowserPage(pageId, fixture.guest)).resolves.toBe(false)
    expect(readBrowserGuestDiscardProtection(fixture.guest).reason).toBe('beforeunload')

    fixture.guest.emit('did-navigate', {}, 'https://example.test/next')
    expect(readBrowserGuestDiscardProtection(fixture.guest)).toEqual({
      webContentsId: 501,
      protection: 'discardable',
      reason: 'clean'
    })
  })

  it('discards a clean hidden page and restores its history on re-attach', async () => {
    const pageId = 'clean-discard-page'
    activePageIds.add(pageId)
    const fixture = createUnloadGuestFixture(pageId, 502)
    disposers.push(fixture.dispose)

    fixture.finishLoad()
    await waitForBrowserPageReady(pageId, fixture.guest)
    setBrowserGuestSemanticVisibility(fixture.guest, false)
    fixture.setBeforeUnloadBlocks(false)

    await expect(discardBrowserPage(pageId, fixture.guest)).resolves.toBe(true)
    expect(fixture.closeCalls).toEqual([{ waitForBeforeUnload: true }])
    expect(fixture.guest.isDestroyed()).toBe(true)

    // Re-attaching restores the saved history captured before waitForBeforeUnload closed the guest.
    const restored = createUnloadGuestFixture(pageId, 503)
    disposers.push(restored.dispose)
    expect(restored.guest.navigationHistory.restore).toHaveBeenCalledWith({
      entries: [
        { url: 'https://example.test/home', title: 'Home' },
        { url: 'https://example.test/editor', title: 'Editor' }
      ],
      index: 1
    })
  })
})
