import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import {
  addBrowserClipboardViewer,
  beginStreamedBrowserClipboardCapture,
  clearStreamedBrowserClipboardCredit,
  flushStreamedBrowserClipboardCaptureOnDialog,
  handleStreamedBrowserClipboardIpc,
  STREAMED_BROWSER_CLIPBOARD_CREDIT_WINDOW_MS
} from './browser-streamed-clipboard-capture'

const makeGuest = (id: number) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies the id and EventEmitter methods used by clipboard capture.
  Object.assign(new EventEmitter(), { id }) as unknown as WebContents & EventEmitter
const send = (
  guest: WebContents,
  payload: unknown,
  opts: { dead?: boolean; missing?: boolean; url?: string; now?: () => number } = {}
): unknown => {
  const frame = opts.missing
    ? null
    : { isDestroyed: () => opts.dead === true, url: opts.url ?? 'https://example.com' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies the sender and senderFrame fields read by handleStreamedBrowserClipboardIpc.
  const event = { sender: guest, senderFrame: frame } as unknown as IpcMainInvokeEvent
  return handleStreamedBrowserClipboardIpc(event, payload, opts.now)
}

describe('streamed browser clipboard capture boundaries', () => {
  it('enforces active capture, secure frame, size limit, and navigation invalidation', () => {
    const g = makeGuest(1001)
    expect([send(g, 'out'), send(g, { probe: true })]).toEqual(['unhandled', 'unhandled'])
    const cap = beginStreamedBrowserClipboardCapture(g, 'v1')
    expect(beginStreamedBrowserClipboardCapture(g, 'v2')).toBeUndefined()
    expect(send(g, { probe: true })).toBe('armed')
    const badUrls = ['http://example.com', 'http://127.evil.com', 'data:text/html,hi', '']
    expect(badUrls.map((url) => send(g, 'x', { url }))).toEqual(Array(4).fill('unhandled'))
    expect([send(g, 'x', { missing: true }), send(g, 'x', { dead: true })]).toEqual([
      'unhandled',
      'unhandled'
    ])
    expect([
      send(g, 'a', { url: 'http://localhost:3000' }),
      send(g, 'b', { url: 'http://127.0.0.2:8080' }),
      send(g, '😀'.repeat(65_537)),
      send(g, 'ok')
    ]).toEqual(['captured', 'captured', 'rejected', 'captured'])
    expect(cap?.result()).toEqual({ clipboardText: 'ok' })
    g.emit('did-navigate')
    expect(send(g, 'post-nav')).toBe('unhandled')
    cap?.close()
    expect(send(g, 'post-close')).toBe('unhandled')
    g.emit('destroyed')
  })

  it('scopes single-use async credit to acting viewer and clears on takeover, rejection, local input, or navigation', () => {
    let clock = 10_000
    const now = () => clock
    const g = makeGuest(1002)
    const [a, b] = [vi.fn(), vi.fn()]
    const stopA = addBrowserClipboardViewer(g.id, { pairedDeviceId: 'a', write: a })
    const stopB = addBrowserClipboardViewer(g.id, { pairedDeviceId: 'b', write: b })
    for (const [p, res] of [
      ['sync', 'captured'],
      [null, 'rejected']
    ] as const) {
      const c = beginStreamedBrowserClipboardCapture(g, 'a', now)
      expect(send(g, p, { now })).toBe(res)
      c?.close()
      expect(send(g, 'tail', { now })).toBe('unhandled')
    }
    beginStreamedBrowserClipboardCapture(g, 'a', now)?.close()
    expect(send(g, { probe: true }, { now })).toBe('armed')
    clock += STREAMED_BROWSER_CLIPBOARD_CREDIT_WINDOW_MS
    expect(send(g, 'async', { now })).toBe('captured')
    expect(a).toHaveBeenCalledWith('async')
    expect(b).not.toHaveBeenCalled()
    expect(send(g, 'second', { now })).toBe('unhandled')
    for (const invalidate of [
      () => expect(send(g, null, { now })).toBe('rejected'),
      () => (clock += STREAMED_BROWSER_CLIPBOARD_CREDIT_WINDOW_MS + 1),
      () => clearStreamedBrowserClipboardCredit(g.id),
      () => clearStreamedBrowserClipboardCredit(g.id, 'b'),
      () => g.emit('before-input-event', {}, { type: 'keyDown' }),
      () => g.emit('did-navigate')
    ]) {
      beginStreamedBrowserClipboardCapture(g, 'a', now)?.close()
      clearStreamedBrowserClipboardCredit(g.id, 'a')
      invalidate()
      expect(send(g, 'blocked', { now })).toBe('unhandled')
    }
    const stopThrow = addBrowserClipboardViewer(g.id, {
      pairedDeviceId: 'a',
      write: vi.fn(() => {
        throw new Error('closed')
      })
    })
    beginStreamedBrowserClipboardCapture(g, 'a', now)?.close()
    expect(send(g, 'safe', { now })).toBe('captured')
    ;[stopThrow, stopA, stopB].forEach((fn) => fn())
    g.emit('destroyed')
  })

  it('flushes captured text once when a JS dialog interrupts the click', () => {
    const g = makeGuest(1003)
    const viewer = vi.fn()
    const stop = addBrowserClipboardViewer(g.id, { pairedDeviceId: 'p', write: viewer })
    const cap = beginStreamedBrowserClipboardCapture(g, 'p')
    expect(send(g, 'before alert')).toBe('captured')
    flushStreamedBrowserClipboardCaptureOnDialog(g.id)
    flushStreamedBrowserClipboardCaptureOnDialog(g.id)
    expect(cap?.result()).toEqual({})
    cap?.close()
    expect(send(g, 'after')).toBe('unhandled')
    // Dialog opened before async invoke arrives still flushes immediately.
    const cap2 = beginStreamedBrowserClipboardCapture(g, 'p')
    flushStreamedBrowserClipboardCaptureOnDialog(g.id)
    expect(send(g, 'late alert')).toBe('captured')
    expect(cap2?.result()).toEqual({})
    cap2?.close()
    expect(viewer.mock.calls).toEqual([['before alert'], ['late alert']])
    stop()
    g.emit('destroyed')
  })
})
