/**
 * Perf contract guarding STA-22014 (PR #54981):
 * - Settled guests must leave active tracking instead of forcing O(H) scans across historical guests.
 * - Rapid show/clear passkey cycling must coalesce notice IPC within the cooldown window.
 */
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebContents, WebFrameMain } from 'electron'
import {
  BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL,
  BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL
} from '../../../shared/browser/prompts/browser-passkey-request'

const ipcEmitter = new EventEmitter()

vi.mock('electron', () => ({
  ipcMain: {
    on: (channel: string, listener: (...args: unknown[]) => void) =>
      ipcEmitter.on(channel, listener),
    removeListener: (channel: string, listener: (...args: unknown[]) => void) =>
      ipcEmitter.removeListener(channel, listener)
  },
  webFrameMain: {
    fromId: () => null
  }
}))

import {
  listenForBrowserPasskeyRequests,
  type BrowserPasskeyRendererContext
} from './browser-passkey-requests'

type SendMock = ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => void>>
type FakeWebContents = Omit<WebContents, 'send'> & { send: SendMock }
type FakeFrame = Omit<WebFrameMain, 'detached' | 'send'> & { detached: boolean; send: SendMock }

function createFakeWebContents(id: number): FakeWebContents {
  const stub = Object.assign(new EventEmitter(), {
    id,
    isDestroyed: () => false,
    send: vi.fn<(channel: string, ...args: unknown[]) => void>()
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implementing only the WebContents members exercised by browser-passkey-requests.
  return stub as unknown as FakeWebContents
}

function createFakeFrame(nodeId: number, origin: string): FakeFrame {
  const stub = {
    frameTreeNodeId: nodeId,
    origin,
    detached: false,
    isDestroyed: () => false,
    send: vi.fn<(channel: string, ...args: unknown[]) => void>()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implementing only the WebFrameMain members exercised by browser-passkey-requests.
  return stub as unknown as FakeFrame
}

function emitPending(guest: FakeWebContents, frame: FakeFrame, pending: boolean): void {
  ipcEmitter.emit(
    BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL,
    { sender: guest, senderFrame: frame },
    pending
  )
}

describe('browser-passkey-requests performance contract (STA-22014)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    ipcEmitter.removeAllListeners()
  })

  it('does not scan settled historical guests and coalesces rapid passkey notice IPC cycling', () => {
    const contexts = new Map<number, BrowserPasskeyRendererContext>()
    const resolveSpy = vi.fn((guestId: number) => contexts.get(guestId) ?? null)
    listenForBrowserPasskeyRequests({
      resolveRendererContext: resolveSpy,
      supportsSystemPasskeys: () => false
    })

    const renderer = createFakeWebContents(30)
    const oldGuests: FakeWebContents[] = []
    for (let i = 0; i < 20; i++) {
      const oldGuest = createFakeWebContents(300 + i)
      oldGuests.push(oldGuest)
      const oldFrame = createFakeFrame(1, 'https://settled.example.com')
      contexts.set(oldGuest.id, { browserPageId: `settled-page-${i}`, renderer })
      emitPending(oldGuest, oldFrame, true)
      emitPending(oldGuest, oldFrame, false)
    }

    resolveSpy.mockClear()
    renderer.send.mockClear()

    const activeGuest = createFakeWebContents(400)
    const activeFrame = createFakeFrame(1, 'https://github.com')
    contexts.set(activeGuest.id, { browserPageId: 'hot-page', renderer })
    for (let i = 0; i < 10; i++) {
      emitPending(activeGuest, activeFrame, true)
      emitPending(activeGuest, activeFrame, false)
    }
    // End pending so the trailing timer must flush the active notice.
    emitPending(activeGuest, activeFrame, true)

    // 21 transitions resolve only the active guest (1 lookup each), never the 20 settled guests.
    expect(resolveSpy).toHaveBeenCalledTimes(21)
    // Burst limit caps immediate sends to 2 before the 100ms cooldown elapses.
    expect(renderer.send).toHaveBeenCalledTimes(2)

    vi.advanceTimersByTime(100)
    expect(renderer.send).toHaveBeenCalledTimes(3)
    expect(renderer.send).toHaveBeenLastCalledWith(BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL, {
      browserPageId: 'hot-page',
      request: { requestId: expect.any(Number), origin: 'https://github.com' }
    })

    activeGuest.emit('destroyed')
    for (const oldGuest of oldGuests) {
      oldGuest.emit('destroyed')
    }
  })
})
