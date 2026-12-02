import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainEvent, WebContents, WebFrameMain } from 'electron'
import {
  BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL,
  BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL,
  BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL,
  formatBrowserPasskeyOriginLabel
} from '../../../shared/browser/prompts/browser-passkey-request'

const ipcEmitter = new EventEmitter()
const framesByRoutingId = new Map<string, WebFrameMain>()

vi.mock('electron', () => ({
  ipcMain: {
    on: (channel: string, listener: (...args: unknown[]) => void) =>
      ipcEmitter.on(channel, listener),
    removeListener: (channel: string, listener: (...args: unknown[]) => void) =>
      ipcEmitter.removeListener(channel, listener)
  },
  webFrameMain: {
    fromId: (processId: number, routingId: number) =>
      framesByRoutingId.get(`${processId}:${routingId}`) ?? null
  }
}))

import {
  cancelBrowserPasskeyRequestsForPage,
  clearBrowserPasskeyRequestForPage,
  getBrowserPasskeyRequest,
  listenForBrowserPasskeyRequests,
  syncBrowserPasskeyRequestForGuest,
  type BrowserPasskeyRendererContext
} from './browser-passkey-requests'

type FakeWebContents = EventEmitter & {
  id: number
  isDestroyed: () => boolean
  send: ReturnType<typeof vi.fn>
}

function createFakeWebContents(id: number): FakeWebContents {
  const emitter = new EventEmitter() as FakeWebContents
  emitter.id = id
  emitter.isDestroyed = () => false
  emitter.send = vi.fn()
  return emitter
}

function createFakeFrame(
  nodeId: number,
  origin: string
): WebFrameMain & {
  send: ReturnType<typeof vi.fn>
  detached: boolean
} {
  return {
    frameTreeNodeId: nodeId,
    origin,
    detached: false,
    isDestroyed: () => false,
    send: vi.fn()
  } as unknown as WebFrameMain & { send: ReturnType<typeof vi.fn>; detached: boolean }
}

function emitPending(guest: FakeWebContents, frame: WebFrameMain, pending: boolean): void {
  const event = { sender: guest, senderFrame: frame } as unknown as IpcMainEvent
  ipcEmitter.emit(BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL, event, pending)
}

describe('browser-passkey-requests', () => {
  let contexts: Map<number, BrowserPasskeyRendererContext>
  let systemPasskeysSupported: boolean
  let onCancelPage: ReturnType<typeof vi.fn<(browserPageId: string) => void>>

  beforeEach(() => {
    contexts = new Map()
    systemPasskeysSupported = false
    onCancelPage = vi.fn<(browserPageId: string) => void>()
    framesByRoutingId.clear()
    listenForBrowserPasskeyRequests({
      resolveRendererContext: (guestId) => contexts.get(guestId) ?? null,
      supportsSystemPasskeys: () => systemPasskeysSupported,
      onCancelPage
    })
  })

  afterEach(() => {
    ipcEmitter.removeAllListeners()
  })

  it('publishes on pending start and auto-clears on settle, navigation, crash, and destroy', () => {
    const renderer = createFakeWebContents(10)
    const guest = createFakeWebContents(20)
    const mainFrame = createFakeFrame(1, 'https://github.com')
    const subFrame = createFakeFrame(2, 'https://sso.example.com')
    framesByRoutingId.set('1:2', subFrame)
    contexts.set(guest.id, {
      browserPageId: 'page-1',
      renderer: renderer as unknown as WebContents
    })

    emitPending(guest, mainFrame, true)
    expect(renderer.send).toHaveBeenCalledTimes(1)
    expect(renderer.send).toHaveBeenLastCalledWith(BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL, {
      browserPageId: 'page-1',
      request: { requestId: expect.any(Number), origin: 'https://github.com' }
    })

    // Duplicate pending report for the same origin does not re-emit.
    emitPending(guest, mainFrame, true)
    expect(renderer.send).toHaveBeenCalledTimes(1)

    // Settling clears the banner.
    emitPending(guest, mainFrame, false)
    expect(renderer.send).toHaveBeenLastCalledWith(BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL, {
      browserPageId: 'page-1',
      request: null
    })

    // Subframe navigation clears its pending request.
    emitPending(guest, subFrame, true)
    expect(renderer.send).toHaveBeenLastCalledWith(BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL, {
      browserPageId: 'page-1',
      request: { requestId: expect.any(Number), origin: 'https://sso.example.com' }
    })
    guest.emit('did-frame-navigate', {}, 'https://sso.example.com/done', 200, 200, false, 1, 2)
    expect(renderer.send).toHaveBeenLastCalledWith(BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL, {
      browserPageId: 'page-1',
      request: null
    })

    // Main-frame navigation clears pending requests.
    emitPending(guest, mainFrame, true)
    guest.emit('did-frame-navigate', {}, 'https://github.com/home', 200, 200, true, 1, 1)
    expect(renderer.send).toHaveBeenLastCalledWith(BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL, {
      browserPageId: 'page-1',
      request: null
    })

    // A removed iframe reports from pagehide with no senderFrame left.
    emitPending(guest, subFrame, true)
    ;(subFrame as { detached: boolean }).detached = true
    ipcEmitter.emit(
      BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL,
      { sender: guest, senderFrame: null },
      false
    )
    expect(renderer.send).toHaveBeenLastCalledWith(BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL, {
      browserPageId: 'page-1',
      request: null
    })

    // Guest destroy still clears even after browserManager drops the guest mapping.
    emitPending(guest, mainFrame, true)
    contexts.delete(guest.id)
    guest.emit('destroyed')
    expect(renderer.send).toHaveBeenLastCalledWith(BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL, {
      browserPageId: 'page-1',
      request: null
    })
  })

  it('suppresses renderer banner on platforms with native system passkeys while keeping agent tracking', () => {
    systemPasskeysSupported = true
    const renderer = createFakeWebContents(11)
    const guest = createFakeWebContents(21)
    const frame = createFakeFrame(1, 'https://github.com')
    contexts.set(guest.id, {
      browserPageId: 'page-win',
      renderer: renderer as unknown as WebContents
    })

    emitPending(guest, frame, true)
    expect(getBrowserPasskeyRequest(guest.id)).toEqual({ origin: 'https://github.com' })
    expect(renderer.send).not.toHaveBeenCalled()

    guest.emit('destroyed')
  })

  it('cancels tab and owned popup guests only for the owning renderer', () => {
    const ownerRenderer = createFakeWebContents(12)
    const otherRenderer = createFakeWebContents(99)
    const tabGuest = createFakeWebContents(22)
    const popupGuest = createFakeWebContents(23)
    const tabFrame = createFakeFrame(1, 'https://github.com')
    const popupFrame = createFakeFrame(1, 'https://accounts.google.com')
    const ownerContext = {
      browserPageId: 'page-2',
      renderer: ownerRenderer as unknown as WebContents
    }
    contexts.set(tabGuest.id, ownerContext)
    contexts.set(popupGuest.id, ownerContext)

    emitPending(tabGuest, tabFrame, true)
    emitPending(popupGuest, popupFrame, true)

    // Another renderer cannot cancel this page's passkey request.
    expect(
      cancelBrowserPasskeyRequestsForPage(otherRenderer as unknown as WebContents, 'page-2')
    ).toBe(false)
    expect(tabFrame.send).not.toHaveBeenCalled()
    expect(popupFrame.send).not.toHaveBeenCalled()
    expect(onCancelPage).not.toHaveBeenCalled()

    // Owning renderer cancels both the tab and its popup.
    expect(
      cancelBrowserPasskeyRequestsForPage(ownerRenderer as unknown as WebContents, 'page-2')
    ).toBe(true)
    expect(tabFrame.send).toHaveBeenCalledWith(BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL)
    expect(popupFrame.send).toHaveBeenCalledWith(BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL)
    expect(onCancelPage).toHaveBeenCalledWith('page-2')

    tabGuest.emit('destroyed')
    popupGuest.emit('destroyed')
  })

  it('syncs pre-registration passkey requests and clears on page unregister', () => {
    const renderer = createFakeWebContents(13)
    const guest = createFakeWebContents(24)
    const frame = createFakeFrame(1, 'https://linear.app')

    emitPending(guest, frame, true)
    expect(renderer.send).not.toHaveBeenCalled()

    const context = { browserPageId: 'page-3', renderer: renderer as unknown as WebContents }
    contexts.set(guest.id, context)
    syncBrowserPasskeyRequestForGuest(guest.id, context)
    expect(renderer.send).toHaveBeenLastCalledWith(BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL, {
      browserPageId: 'page-3',
      request: { requestId: expect.any(Number), origin: 'https://linear.app' }
    })

    clearBrowserPasskeyRequestForPage('page-3')
    expect(renderer.send).toHaveBeenLastCalledWith(BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL, {
      browserPageId: 'page-3',
      request: null
    })

    guest.emit('destroyed')
  })

  it('formats http(s) origins as hosts and rejects opaque or non-web origins', () => {
    expect(formatBrowserPasskeyOriginLabel('https://github.com')).toBe('github.com')
    expect(formatBrowserPasskeyOriginLabel('http://localhost:3000')).toBe('localhost:3000')
    expect(formatBrowserPasskeyOriginLabel('null')).toBeNull()
    expect(formatBrowserPasskeyOriginLabel('file:///tmp/index.html')).toBeNull()
    expect(formatBrowserPasskeyOriginLabel('')).toBeNull()
  })
})
