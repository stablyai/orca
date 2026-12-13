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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies id and EventEmitter methods used by clipboard capture.
  Object.assign(new EventEmitter(), { id }) as unknown as WebContents & EventEmitter
const send = (
  guest: WebContents,
  payload: unknown,
  opts: { dead?: boolean; missing?: boolean; url?: string; now?: () => number } = {}
): unknown => {
  const frame = opts.missing
    ? null
    : { isDestroyed: () => opts.dead === true, url: opts.url ?? 'https://example.com' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies sender and senderFrame fields read by handleStreamedBrowserClipboardIpc.
  const event = { sender: guest, senderFrame: frame } as unknown as IpcMainInvokeEvent
  return handleStreamedBrowserClipboardIpc(event, payload, opts.now)
}

describe('streamed browser clipboard capture boundaries', () => {
  it('enforces active capture, secure frame, size limit, local input abort, and navigation invalidation', () => {
    const g = makeGuest(1001)
    expect([send(g, 'out'), send(g, { probe: true })]).toEqual(['unhandled', 'unhandled'])
    const cap = beginStreamedBrowserClipboardCapture(g, 'v1')
    expect(beginStreamedBrowserClipboardCapture(g, 'v2')).toBeUndefined()
    expect(typeof send(g, { probe: true })).toBe('number')
    const bad = [
      { missing: true },
      { dead: true },
      { url: 'http://example.com' },
      { url: 'http://127.evil.com' },
      { url: 'data:text/html,hi' },
      { url: '' }
    ]
    expect(bad.map((o) => send(g, 'x', o))).toEqual(Array(6).fill('unhandled'))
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
    // Native desktop input aborts an active capture so a local copy cannot leak to the viewer.
    const cap2 = beginStreamedBrowserClipboardCapture(g, 'v1')
    g.emit('before-input-event', {}, { type: 'keyDown' })
    expect([send(g, 'local-secret'), cap2?.result()]).toEqual(['unhandled', {}])
    cap2?.close()
    g.emit('destroyed')
  })

  it('scopes single-use token-bound async credit and clears on takeover, rejection, local input, or navigation', () => {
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
    const staleToken = send(g, { probe: true }, { now })
    beginStreamedBrowserClipboardCapture(g, 'a', now)?.close()
    const freshToken = send(g, { probe: true }, { now })
    expect(send(g, { text: 'stale', token: staleToken }, { now })).toBe('unhandled')
    clock += STREAMED_BROWSER_CLIPBOARD_CREDIT_WINDOW_MS
    expect(send(g, { text: 'async', token: freshToken }, { now })).toBe('captured')
    expect([a.mock.calls, b.mock.calls, send(g, 'second', { now })]).toEqual([
      [['async']],
      [],
      'unhandled'
    ])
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
    expect([send(g, 'after flush'), cap?.result()]).toEqual(['unhandled', {}])
    cap?.close()
    const cap2 = beginStreamedBrowserClipboardCapture(g, 'p')
    flushStreamedBrowserClipboardCaptureOnDialog(g.id)
    expect([send(g, 'late alert'), send(g, 'late second'), cap2?.result()]).toEqual([
      'captured',
      'unhandled',
      {}
    ])
    cap2?.close()
    expect(viewer.mock.calls).toEqual([['before alert'], ['late alert']])
    stop()
    g.emit('destroyed')
  })
})
