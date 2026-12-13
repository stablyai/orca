import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { IpcMainEvent, WebContents } from 'electron'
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies the sender, senderFrame, and returnValue fields read by handleStreamedBrowserClipboardIpc.
  const event = { sender: guest, senderFrame: frame } as unknown as IpcMainEvent
  handleStreamedBrowserClipboardIpc(event, payload, opts.now)
  return event.returnValue
}

describe('streamed browser clipboard capture boundaries', () => {
  it('enforces active capture, secure frame, size limit, and navigation invalidation', () => {
    const g = makeGuest(1001)
    expect([send(g, 'out'), send(g, { probe: true })]).toEqual(['unhandled', 'unhandled'])
    const cap = beginStreamedBrowserClipboardCapture(g, 'v1')
    expect(beginStreamedBrowserClipboardCapture(g, 'v2')).toBeUndefined()
    expect(send(g, { probe: true })).toBe('armed')
    expect(send(g, 'x', { missing: true })).toBe('unhandled')
    expect(send(g, 'x', { dead: true })).toBe('unhandled')
    expect(send(g, 'x', { url: 'http://example.com' })).toBe('unhandled')
    expect(send(g, 'x', { url: 'http://127.evil.com' })).toBe('unhandled')
    expect(send(g, 'x', { url: 'data:text/html,hi' })).toBe('unhandled')
    expect(send(g, 'x', { url: '' })).toBe('unhandled')
    expect(send(g, 'local', { url: 'http://localhost:3000' })).toBe('captured')
    expect(send(g, 'local2', { url: 'http://127.0.0.2:8080' })).toBe('captured')
    expect(send(g, '😀'.repeat(65_537))).toBe('rejected')
    expect(send(g, 'ok')).toBe('captured')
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
      write: () => {
        throw new Error('closed')
      }
    })
    beginStreamedBrowserClipboardCapture(g, 'a', now)?.close()
    expect(send(g, 'safe', { now })).toBe('captured')
    ;[stopThrow, stopA, stopB].forEach((stop) => stop())
    g.emit('destroyed')
  })

  it('flushes captured text once when a JS dialog interrupts the click', () => {
    const g = makeGuest(1003)
    const viewer = vi.fn()
    const stop = addBrowserClipboardViewer(g.id, { pairedDeviceId: 'p', write: viewer })
    const cap = beginStreamedBrowserClipboardCapture(g, 'p')
    expect(send(g, 'before alert')).toBe('captured')
    flushStreamedBrowserClipboardCaptureOnDialog(g.id)
    expect(viewer).toHaveBeenCalledWith('before alert')
    expect(cap?.result()).toEqual({})
    flushStreamedBrowserClipboardCaptureOnDialog(g.id)
    cap?.close()
    expect(viewer).toHaveBeenCalledTimes(1)
    expect(send(g, 'after')).toBe('unhandled')
    stop()
    g.emit('destroyed')
  })
})
