import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const mainWindow: { id: number } | null = { id: 1 }
  return {
    contentsById: new Map<number, { id: number; session: Electron.Session; destroyed: boolean }>(),
    guestByPageId: new Map<string, number>(),
    mainWindow,
    popoutsBySession: new Map<
      Electron.Session,
      { webContents: { id: number; isDestroyed: () => boolean } }[]
    >(),
    savedSessionReadCount: 0,
    frames: new Map<string, { send: ReturnType<typeof vi.fn>; url: string; destroyed: boolean }>()
  }
})

vi.mock('electron', () => ({
  MessageChannelMain: class {
    port1 = { once: vi.fn(), removeListener: vi.fn(), start: vi.fn(), close: vi.fn() }
    port2 = { close: vi.fn() }
  },
  webContents: {
    fromId: (id: number) => {
      const entry = mocks.contentsById.get(id)
      return entry
        ? { id: entry.id, session: entry.session, isDestroyed: () => entry.destroyed }
        : undefined
    }
  },
  webFrameMain: {
    fromId: (processId: number, routingId: number) => {
      const entry = mocks.frames.get(`${processId}:${routingId}`)
      return entry ? { url: entry.url, isDestroyed: () => entry.destroyed, send: entry.send } : null
    }
  }
}))

vi.mock('../../../ipc/renderer-requests/renderer-lifetime-abort', () => ({
  abortWhenRendererGone: () => new AbortController()
}))
vi.mock('../../guest-lifecycle/manager/browser-manager', () => ({
  browserManager: {
    getGuestWebContentsId: (pageId: string) => mocks.guestByPageId.get(pageId) ?? null,
    getWebContentsIdByTabId: () => mocks.guestByPageId,
    getTabIdForWebContentsId: () => null
  }
}))
vi.mock('../../../runtime/browser/tabs/browser-tab-renderer-close', () => ({}))
vi.mock('../../../runtime/browser/tabs/browser-tab-renderer-activate', () => ({}))
vi.mock('../actions/browser-extension-popup-host', () => ({ closeBrowserExtensionPopup: vi.fn() }))
vi.mock('../browser-extension-support', () => ({ isBrowserExtensionSupportEnabled: () => true }))
vi.mock('../side-panel/browser-extension-side-panel-guests', () => ({
  isBrowserExtensionSidePanelGuest: () => false
}))
vi.mock('../permissions/browser-extension-tab-url-access', () => ({
  canExtensionSeeTabUrl: () => true
}))
vi.mock('../tabs-and-windows/browser-extension-discarded-tabs', () => ({
  findDiscardedBrowserTabForPage: () => {
    mocks.savedSessionReadCount += 1
    return null
  }
}))
vi.mock('../tabs-and-windows/browser-extension-window-model', () => ({
  WINDOW_ID_CURRENT: -2,
  getBrowserExtensionMainWindow: () => mocks.mainWindow,
  getBrowserExtensionWindow: () => null,
  getLastFocusedBrowserExtensionWindowId: () => null,
  getPopoutWindowForWebContents: () => null,
  listPopoutWindowsInSession: (sess: Electron.Session) => mocks.popoutsBySession.get(sess) ?? [],
  presentBrowserExtensionWindow: vi.fn()
}))

import {
  BROWSER_EXTENSION_ACTIVE_TABS_EVENT,
  BROWSER_EXTENSION_ACTIVE_TABS_NAMESPACE,
  BROWSER_EXTENSION_EVENT_CHANNEL
} from '../../../../shared/browser/extensions/browser-extension-channels'
import {
  ensureHostSessionState,
  ensureWorkerContext,
  forgetHostSession,
  setBrowserExtensionActiveTabsReader,
  setFrameListening,
  syncBrowserExtensionActiveTabs
} from './browser-extension-contexts'
import { eventKey } from './browser-extension-event-dispatch'
import { attachWorkerEventStream } from './browser-extension-worker-event-stream'
import {
  getActiveBrowserExtensionTabIds,
  recordActiveBrowserPage
} from '../tabs-and-windows/browser-extension-tab-model'

const EXT_ID = 'a'.repeat(32)
const ACTIVE_KEY = eventKey(
  BROWSER_EXTENSION_ACTIVE_TABS_NAMESPACE,
  BROWSER_EXTENSION_ACTIVE_TABS_EVENT
)
const activePayload = (ids: number[]) => ({
  namespace: BROWSER_EXTENSION_ACTIVE_TABS_NAMESPACE,
  event: BROWSER_EXTENSION_ACTIVE_TABS_EVENT,
  args: [ids]
})

function makeFrame(sess: Electron.Session, wcId: number, processId: number, routingId: number) {
  const send = vi.fn()
  mocks.frames.set(`${processId}:${routingId}`, {
    send,
    url: `chrome-extension://${EXT_ID}/popup.html`,
    destroyed: false
  })
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal WebContents/WebFrameMain shape read by setFrameListening.
    webContents: { id: wcId, session: sess } as unknown as Electron.WebContents,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal WebFrameMain shape read by createBrowserExtensionFrameContext.
    frame: { processId, routingId, postMessage: vi.fn() } as unknown as Electron.WebFrameMain,
    send
  }
}

describe('active browser extension tab model sync', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: opaque session keys for stateBySession Map.
  const sessA = { name: 'profile-a' } as unknown as Electron.Session
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: opaque session keys for stateBySession Map.
  const sessB = { name: 'profile-b' } as unknown as Electron.Session

  beforeEach(() => {
    mocks.contentsById.clear()
    mocks.guestByPageId.clear()
    mocks.popoutsBySession.clear()
    mocks.frames.clear()
    mocks.mainWindow = { id: 1 }
    mocks.savedSessionReadCount = 0
    setBrowserExtensionActiveTabsReader(getActiveBrowserExtensionTabIds)
  })

  afterEach(() => {
    forgetHostSession(sessA)
    forgetHostSession(sessB)
    setBrowserExtensionActiveTabsReader(null)
  })

  it('syncs cross-profile switches, keeps live popouts, skips destroyed popouts, and never scans discarded sessions', () => {
    mocks.contentsById.set(10, { id: 10, session: sessA, destroyed: false })
    mocks.contentsById.set(20, { id: 20, session: sessB, destroyed: false })
    mocks.guestByPageId.set('page-a', 10)
    mocks.guestByPageId.set('page-b', 20)
    mocks.popoutsBySession.set(sessA, [
      { webContents: { id: 30, isDestroyed: () => false } },
      {
        webContents: {
          get id(): number {
            throw new TypeError('Object has been destroyed')
          },
          isDestroyed: () => true
        }
      }
    ])

    const stateA = ensureHostSessionState(sessA, 'profile-a')
    const stateB = ensureHostSessionState(sessB, 'profile-b')
    const sendWorkerA = vi.fn()
    const sendWorkerB = vi.fn()
    attachWorkerEventStream(ensureWorkerContext(stateA, EXT_ID, `chrome-extension://${EXT_ID}/`), {
      send: sendWorkerA,
      close: vi.fn()
    })
    const stoppedWorkerA = ensureWorkerContext(
      stateA,
      'b'.repeat(32),
      `chrome-extension://${'b'.repeat(32)}/`
    )
    attachWorkerEventStream(ensureWorkerContext(stateB, EXT_ID, `chrome-extension://${EXT_ID}/`), {
      send: sendWorkerB,
      close: vi.fn()
    })
    const frameA = makeFrame(sessA, 100, 1, 1)
    setFrameListening(stateA, EXT_ID, frameA.webContents, frameA.frame, ACTIVE_KEY, true)

    // 1. Activate page-a: profile A gets [10, 30] (skipping destroyed popout without throwing).
    recordActiveBrowserPage('page-a')
    expect(sendWorkerA).toHaveBeenLastCalledWith(activePayload([10, 30]))
    expect(frameA.send).toHaveBeenLastCalledWith(
      BROWSER_EXTENSION_EVENT_CHANNEL,
      activePayload([10, 30])
    )
    expect(stoppedWorkerA.queue).toEqual([])

    // 2. Unchanged sync sends zero duplicate pushes.
    sendWorkerA.mockClear()
    sendWorkerB.mockClear()
    frameA.send.mockClear()
    syncBrowserExtensionActiveTabs()
    expect(sendWorkerA).not.toHaveBeenCalled()
    expect(sendWorkerB).not.toHaveBeenCalled()
    expect(frameA.send).not.toHaveBeenCalled()

    // 3. Switch to profile B (page-b): profile A drops 10 (keeps popout 30), profile B gets [20].
    recordActiveBrowserPage('page-b')
    expect(sendWorkerA).toHaveBeenLastCalledWith(activePayload([30]))
    expect(frameA.send).toHaveBeenLastCalledWith(
      BROWSER_EXTENSION_EVENT_CHANNEL,
      activePayload([30])
    )
    expect(sendWorkerB).toHaveBeenLastCalledWith(activePayload([20]))

    // 4. Switching to an unregistered/discarded page clears B to [], and getActiveBrowserExtensionTabIds
    //    never touches findDiscardedBrowserTabForPage (only recordActiveBrowserPage's own lookup runs once).
    mocks.savedSessionReadCount = 0
    recordActiveBrowserPage('unregistered-page')
    expect(sendWorkerB).toHaveBeenLastCalledWith(activePayload([]))
    const callsFromRecord = mocks.savedSessionReadCount
    expect(getActiveBrowserExtensionTabIds(sessA)).toEqual([30])
    expect(getActiveBrowserExtensionTabIds(sessB)).toEqual([])
    syncBrowserExtensionActiveTabs()
    expect(mocks.savedSessionReadCount).toBe(callsFromRecord)
  })
})
