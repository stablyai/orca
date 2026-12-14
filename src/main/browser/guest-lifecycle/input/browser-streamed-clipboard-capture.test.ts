import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent, WebContents, WebFrameMain } from 'electron'
import {
  addBrowserClipboardViewer,
  beginStreamedBrowserClipboardCapture,
  clearStreamedBrowserClipboardCredit,
  flushStreamedBrowserClipboardCaptureOnDialog,
  handleStreamedBrowserClipboardIpc,
  STREAMED_BROWSER_CLIPBOARD_CREDIT_WINDOW_MS
} from './browser-streamed-clipboard-capture'
import {
  armViewerClipboardCapture,
  runWithViewerClipboardCapture
} from './browser-streamed-clipboard-rpc'
import {
  setBrowserClipboardFrameResolver,
  setBrowserClipboardServerPageCheck,
  shouldEnableStreamedBrowserClipboardOnFrameQuery
} from './browser-streamed-clipboard-arming'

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

  it('arms without waiting for frame replies, re-arms after main and subframe navigation, and disarms on last-viewer detach', async () => {
    const makeFrame = (initialUrl: string) => {
      const sent: unknown[][] = []
      let url = initialUrl
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies WebFrameMain fields read by clipboard arming.
      const frame = {
        get url() {
          return url
        },
        isDestroyed: () => false,
        send: (_channel: string, ...args: unknown[]) => sent.push(args)
      } as unknown as WebFrameMain
      return {
        frame,
        sent,
        setUrl: (next: string) => {
          url = next
        }
      }
    }
    const desktopA = makeFrame('https://example.com')
    const desktopB = makeFrame('https://example.com/sub')
    const desktopC = makeFrame('https://example.com/late-sub')
    const declinedSub = makeFrame('')
    const insecure = makeFrame('http://insecure.example/ad')
    const subtree = [desktopA.frame, desktopB.frame, insecure.frame]
    const desktopMain = Object.assign(desktopA.frame, { framesInSubtree: subtree })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies id, isDestroyed, mainFrame, and EventEmitter methods.
    const guest = Object.assign(new EventEmitter(), {
      id: 1004,
      isDestroyed: () => false,
      mainFrame: desktopMain
    }) as unknown as WebContents & EventEmitter
    const serverPages = new Set<number>()
    const framesById = new Map<string, WebFrameMain>([['2:7', declinedSub.frame]])
    setBrowserClipboardServerPageCheck((id) => serverPages.has(id))
    setBrowserClipboardFrameResolver((pid, rid) => framesById.get(`${pid}:${rid}`) ?? null)
    try {
      shouldEnableStreamedBrowserClipboardOnFrameQuery(guest.id, desktopA.frame)
      shouldEnableStreamedBrowserClipboardOnFrameQuery(guest.id, desktopB.frame)

      // Unviewed desktop tab does not arm on capture input.
      await runWithViewerClipboardCapture(guest, true, async () => ({}))
      expect([desktopA.sent, desktopB.sent]).toEqual([[], []])

      // First capture input arms eligible frames without waiting on frame replies or timers.
      const stop = addBrowserClipboardViewer(guest.id, { pairedDeviceId: 'v1', write: () => {} })
      vi.useFakeTimers()
      try {
        let dispatched = false
        await runWithViewerClipboardCapture(guest, true, async () => {
          dispatched = true
          return { ok: true }
        })
        expect(dispatched).toBe(true)
        expect([desktopA.sent, desktopB.sent, insecure.sent]).toEqual([[[true]], [[true]], []])

        // Subsequent input does not re-send to already-armed frames.
        await runWithViewerClipboardCapture(guest, true, async () => ({ ok: true }))
        expect([desktopA.sent.length, desktopB.sent.length]).toEqual([1, 1])

        // New frames loaded while armed enable via frame query.
        subtree.push(desktopC.frame)
        expect(shouldEnableStreamedBrowserClipboardOnFrameQuery(guest.id, desktopC.frame)).toBe(
          true
        )

        // Subframe declined on load-time query (empty URL) arms on did-frame-navigate commit.
        expect(shouldEnableStreamedBrowserClipboardOnFrameQuery(guest.id, declinedSub.frame)).toBe(
          false
        )
        declinedSub.setUrl('https://example.com/committed')
        subtree.push(declinedSub.frame)
        guest.emit(
          'did-frame-navigate',
          {},
          'https://example.com/committed',
          200,
          'OK',
          false,
          2,
          7
        )
        expect(declinedSub.sent).toEqual([[true]])

        // Main-frame navigation re-arms mainFrame on next input.
        guest.emit('did-navigate')
        await runWithViewerClipboardCapture(guest, true, async () => ({ ok: true }))
        expect([desktopA.sent, desktopB.sent]).toEqual([[[true], [true]], [[true]]])
      } finally {
        vi.useRealTimers()
      }

      // Disarm works for server pages as well as desktop tabs when the last viewer detaches.
      serverPages.add(guest.id)
      stop()
      expect(desktopA.sent.at(-1)).toEqual([false])
      expect(desktopB.sent.at(-1)).toEqual([false])
      expect(desktopC.sent.at(-1)).toEqual([false])
      expect(declinedSub.sent.at(-1)).toEqual([false])
      expect(shouldEnableStreamedBrowserClipboardOnFrameQuery(guest.id, desktopA.frame)).toBe(false)
    } finally {
      setBrowserClipboardFrameResolver(null)
      setBrowserClipboardServerPageCheck(null)
      guest.emit('destroyed')
    }
  })

  it('returns a focused-frame round trip behind a cold enable so the first key cannot outrun the bridge', async () => {
    const log: string[] = []
    const makeFrame = (name: string, url: string) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies WebFrameMain fields read by clipboard arming.
      ({
        url,
        isDestroyed: () => false,
        send: (_channel: string, enabled: unknown) => log.push(`${name}:send:${enabled}`),
        executeJavaScript: (code: string) => {
          log.push(`${name}:eval:${code}`)
          return Promise.reject(new Error('frame gone'))
        }
      }) as unknown as WebFrameMain
    const main = makeFrame('main', 'https://example.com')
    const focused = makeFrame('sub', 'https://example.com/sub')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies id, isDestroyed, frame tree, and EventEmitter methods.
    const guest = Object.assign(new EventEmitter(), {
      id: 1005,
      isDestroyed: () => false,
      mainFrame: Object.assign(main, { framesInSubtree: [main, focused] }),
      focusedFrame: focused
    }) as unknown as WebContents & EventEmitter
    const stop = addBrowserClipboardViewer(guest.id, { pairedDeviceId: 'v1', write: () => {} })
    try {
      const cold = armViewerClipboardCapture(guest, true)
      expect(cold).toBeInstanceOf(Promise)
      // A frame that dies mid round trip still lets the key proceed.
      await expect(cold).resolves.toBeUndefined()
      expect(log).toEqual(['main:send:true', 'sub:send:true', 'sub:eval:0'])
      // Armed guests keep the constant-time path with no round trip.
      expect(armViewerClipboardCapture(guest, true)).toBeUndefined()
      expect(log).toHaveLength(3)
    } finally {
      stop()
      guest.emit('destroyed')
    }
  })
})
