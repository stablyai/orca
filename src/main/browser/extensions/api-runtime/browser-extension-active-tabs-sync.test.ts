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
  BROWSER_EXTENSION_API_ACTIVE_TABS_URL,
  BROWSER_EXTENSION_API_EVENTS_URL,
  decodeBrowserExtensionWireJson
} from '../../../../shared/browser/extensions/browser-extension-worker-api'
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
import { handleBrowserExtensionWorkerRequest } from './browser-extension-worker-api-host'
import {
  createWorkerStreamCollector,
  makeWorkerProtocolRequest,
  makeWorkerTestSession
} from './browser-extension-active-tabs-sync.test-support'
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
  const extIds = [EXT_ID, 'b'.repeat(32), 'c'.repeat(32)]
  const sessA = makeWorkerTestSession('profile-a', extIds)
  const sessB = makeWorkerTestSession('profile-b', extIds)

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
    const sendUnsubscribedWorkerA = vi.fn()
    const sendWorkerB = vi.fn()
    attachWorkerEventStream(ensureWorkerContext(stateA, EXT_ID, `chrome-extension://${EXT_ID}/`), {
      send: sendWorkerA,
      close: vi.fn(),
      activeTabsSubscribed: true
    })
    attachWorkerEventStream(
      ensureWorkerContext(stateA, 'c'.repeat(32), `chrome-extension://${'c'.repeat(32)}/`),
      {
        send: sendUnsubscribedWorkerA,
        close: vi.fn(),
        activeTabsSubscribed: false
      }
    )
    const stoppedWorkerA = ensureWorkerContext(
      stateA,
      'b'.repeat(32),
      `chrome-extension://${'b'.repeat(32)}/`
    )
    attachWorkerEventStream(ensureWorkerContext(stateB, EXT_ID, `chrome-extension://${EXT_ID}/`), {
      send: sendWorkerB,
      close: vi.fn(),
      activeTabsSubscribed: true
    })
    const frameA = makeFrame(sessA, 100, 1, 1)
    setFrameListening(stateA, EXT_ID, frameA.webContents, frameA.frame, ACTIVE_KEY, true)

    // 1. Activate page-a: profile A gets [10, 30] (skipping destroyed popout without throwing).
    recordActiveBrowserPage('page-a')
    expect(sendWorkerA).toHaveBeenLastCalledWith(activePayload([10, 30]))
    expect(sendUnsubscribedWorkerA).not.toHaveBeenCalled()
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
    expect(sendUnsubscribedWorkerA).not.toHaveBeenCalled()
    expect(sendWorkerB).not.toHaveBeenCalled()
    expect(frameA.send).not.toHaveBeenCalled()

    // 3. Switch to profile B (page-b): profile A drops 10 (keeps popout 30), profile B gets [20].
    recordActiveBrowserPage('page-b')
    expect(sendWorkerA).toHaveBeenLastCalledWith(activePayload([30]))
    expect(sendUnsubscribedWorkerA).not.toHaveBeenCalled()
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
    expect(sendUnsubscribedWorkerA).not.toHaveBeenCalled()
    const callsFromRecord = mocks.savedSessionReadCount
    expect(getActiveBrowserExtensionTabIds(sessA)).toEqual([30])
    expect(getActiveBrowserExtensionTabIds(sessB)).toEqual([])
    syncBrowserExtensionActiveTabs()
    expect(mocks.savedSessionReadCount).toBe(callsFromRecord)
  })

  it('seeds subscribed workers on connect, late subscribe, and reconnect while sending nothing to unsubscribed workers', async () => {
    mocks.contentsById.set(10, { id: 10, session: sessA, destroyed: false })
    mocks.contentsById.set(11, { id: 11, session: sessA, destroyed: false })
    mocks.guestByPageId.set('page-10', 10)
    mocks.guestByPageId.set('page-11', 11)
    recordActiveBrowserPage('page-10')

    const stateA = ensureHostSessionState(sessA, 'profile-a')

    // Unsubscribed worker opens stream: zero initial snapshot, zero tab-switch pushes.
    const idleStream = await handleBrowserExtensionWorkerRequest(
      sessA,
      stateA,
      makeWorkerProtocolRequest(BROWSER_EXTENSION_API_EVENTS_URL, EXT_ID)
    )
    const idleEvents = createWorkerStreamCollector(idleStream.body!)
    expect(await idleEvents.take()).toEqual([])
    recordActiveBrowserPage('page-11')
    expect(await idleEvents.take()).toEqual([])

    // Late subscription via /api/active-tabs seeds current ids and opts the open stream into future pushes.
    const lateSub = await handleBrowserExtensionWorkerRequest(
      sessA,
      stateA,
      makeWorkerProtocolRequest(BROWSER_EXTENSION_API_ACTIVE_TABS_URL, EXT_ID)
    )
    expect(decodeBrowserExtensionWireJson(await lateSub.text())).toEqual([11])
    recordActiveBrowserPage('page-10')
    expect(await idleEvents.take()).toEqual([activePayload([10])])

    // Disconnect while active tab changes to 11, then reconnect with activeTabs: true.
    await idleEvents.cancel()
    recordActiveBrowserPage('page-11')
    const reconnected = await handleBrowserExtensionWorkerRequest(
      sessA,
      stateA,
      makeWorkerProtocolRequest(BROWSER_EXTENSION_API_EVENTS_URL, EXT_ID, { activeTabs: true })
    )
    const reconnectedEvents = createWorkerStreamCollector(reconnected.body!)
    expect(await reconnectedEvents.take()).toEqual([activePayload([11])])

    // Switching back to 10 must not be falsely deduplicated against stale pre-disconnect state.
    recordActiveBrowserPage('page-10')
    expect(await reconnectedEvents.take()).toEqual([activePayload([10])])

    // Reconnecting without activeTabs drops the subscription.
    await reconnectedEvents.cancel()
    const freshUnsubscribed = await handleBrowserExtensionWorkerRequest(
      sessA,
      stateA,
      makeWorkerProtocolRequest(BROWSER_EXTENSION_API_EVENTS_URL, EXT_ID)
    )
    const freshEvents = createWorkerStreamCollector(freshUnsubscribed.body!)
    expect(await freshEvents.take()).toEqual([])
    recordActiveBrowserPage('page-11')
    expect(await freshEvents.take()).toEqual([])
    await freshEvents.cancel()

    // /api/active-tabs returns null when no worker stream is attached.
    const noStreamSub = await handleBrowserExtensionWorkerRequest(
      sessA,
      stateA,
      makeWorkerProtocolRequest(BROWSER_EXTENSION_API_ACTIVE_TABS_URL, EXT_ID)
    )
    expect(decodeBrowserExtensionWireJson(await noStreamSub.text())).toBeNull()
  })

  it('reconciles dedup state across multiple subscribers after pre-sync drift and deduplicates popout ids', async () => {
    const stateA = ensureHostSessionState(sessA, 'profile-a')
    // W1 connects while active tab is [] and sync establishes lastActiveTabIds = [].
    const existing = await handleBrowserExtensionWorkerRequest(
      sessA,
      stateA,
      makeWorkerProtocolRequest(BROWSER_EXTENSION_API_EVENTS_URL, EXT_ID, { activeTabs: true })
    )
    const existingEvents = createWorkerStreamCollector(existing.body!)
    expect(await existingEvents.take()).toEqual([activePayload([])])
    recordActiveBrowserPage('pending-page')
    expect(await existingEvents.take()).toEqual([activePayload([])])

    // Guest registers before announceRegisteredTab syncs; W2 AND W3 subscribe and get [10].
    mocks.contentsById.set(10, { id: 10, session: sessA, destroyed: false })
    mocks.guestByPageId.set('pending-page', 10)
    const worker2 = await handleBrowserExtensionWorkerRequest(
      sessA,
      stateA,
      makeWorkerProtocolRequest(BROWSER_EXTENSION_API_EVENTS_URL, 'b'.repeat(32), {
        activeTabs: true
      })
    )
    const worker2Events = createWorkerStreamCollector(worker2.body!)
    expect(await worker2Events.take()).toEqual([activePayload([10])])

    const worker3 = await handleBrowserExtensionWorkerRequest(
      sessA,
      stateA,
      makeWorkerProtocolRequest(BROWSER_EXTENSION_API_EVENTS_URL, 'c'.repeat(32), {
        activeTabs: true
      })
    )
    const worker3Events = createWorkerStreamCollector(worker3.body!)
    expect(await worker3Events.take()).toEqual([activePayload([10])])

    // When the deferred sync runs with [10], W1 MUST receive [10] (W3 must not have re-poisoned dedup).
    syncBrowserExtensionActiveTabs(sessA)
    expect(await existingEvents.take()).toEqual([activePayload([10])])

    // Switching away to another unregistered page broadcasts [] to every subscriber.
    recordActiveBrowserPage('other-unregistered')
    expect(await existingEvents.take()).toEqual([activePayload([])])
    expect(await worker2Events.take()).toEqual([activePayload([10]), activePayload([])])
    expect(await worker3Events.take()).toEqual([activePayload([10]), activePayload([])])

    // Duplicate popout webContents ids collapse cleanly in insertion order.
    mocks.popoutsBySession.set(sessA, [
      { webContents: { id: 40, isDestroyed: () => false } },
      { webContents: { id: 40, isDestroyed: () => false } },
      { webContents: { id: 41, isDestroyed: () => false } }
    ])
    expect(getActiveBrowserExtensionTabIds(sessA)).toEqual([40, 41])

    await existingEvents.cancel()
    await worker2Events.cancel()
    await worker3Events.cancel()
  })
})
