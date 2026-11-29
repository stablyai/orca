// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcStreamSubscribeOptions } from '../../transport/rpc/rpc-client-stream-request'
import { createBrowserFramePacer } from './browser-frame-pacer'
import { BrowserScreencastOpcode, type BrowserScreencastFrame } from './browser-screencast-protocol'
import {
  assembleMobileBrowserScreencastRequest,
  MOBILE_VIEW_DEVICE_SCALE_FACTOR
} from './browser-screencast-request-parameters'
import { subscribeMobileBrowserStream } from './mobile-browser-stream-subscription'

vi.mock('./browser-frame-layer-paint', async () => await import('./browser-frame-layer-paint.web'))

type Deferred = {
  resolve: () => void
  reject: (error?: unknown) => void
}

type DecodeRecord = { src: string; deferred: Deferred }

function createDecodeImage(): {
  image: HTMLImageElement
  decodes: DecodeRecord[]
  frameDecodes: () => DecodeRecord[]
} {
  const image = document.createElement('img')
  const decodes: DecodeRecord[] = []
  image.decode = () => {
    const src = image.getAttribute('src') ?? ''
    if (!src.startsWith('/screencast-frame/')) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve, reject) => {
      decodes.push({ src, deferred: { resolve, reject } })
    })
  }
  return {
    image,
    decodes,
    frameDecodes: () => decodes.filter((entry) => entry.src.startsWith('/screencast-frame/'))
  }
}

function urlFrame(seq: number): BrowserScreencastFrame {
  return {
    opcode: BrowserScreencastOpcode.Frame,
    seq,
    format: 'jpeg',
    metadata: {},
    url: `/screencast-frame/00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`
  }
}

function readAckParams(params: unknown): { subscriptionId: string; seq: number } | null {
  if (
    typeof params !== 'object' ||
    params === null ||
    !('subscriptionId' in params) ||
    !('seq' in params) ||
    typeof params.subscriptionId !== 'string' ||
    typeof params.seq !== 'number'
  ) {
    return null
  }
  return { subscriptionId: params.subscriptionId, seq: params.seq }
}

function createHarness() {
  const acks: Array<{ subscriptionId: string; seq: number }> = []
  let onData: ((payload: unknown) => void) | null = null
  let onBinaryFrame: RpcStreamSubscribeOptions['onBinaryFrame']
  const client: RpcClient = {
    sendRequest: (method, params) => {
      if (method === 'browser.screencast.ack') {
        const ack = readAckParams(params)
        if (ack) {
          acks.push(ack)
        }
      }
      return Promise.resolve({ id: 'ack', ok: true, result: {} })
    },
    subscribe: (_method, _params, listener, options) => {
      onData = listener
      onBinaryFrame = options?.onBinaryFrame
      return () => {
        onData = null
        onBinaryFrame = undefined
      }
    },
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 0,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }

  const shownSeqs: number[] = []
  const layer0 = createDecodeImage()
  const layer1 = createDecodeImage()
  let mounted = false

  const framePacer = createBrowserFramePacer({
    initialUri: null,
    setFrameUri: (uri) => {
      if (uri !== null && !mounted) {
        mounted = true
        framePacer.layers[0].attachImage(layer0.image)
        framePacer.layers[1].attachImage(layer1.image)
      }
    },
    onShown: ({ frame }) => {
      shownSeqs.push(frame.seq)
    }
  })

  const streamRequest = assembleMobileBrowserScreencastRequest(
    { width: 390, height: 800 },
    3,
    'mobile',
    MOBILE_VIEW_DEVICE_SCALE_FACTOR,
    true
  )!

  const unsubscribe = subscribeMobileBrowserStream({
    busyRef: { current: false },
    cacheKey: 'tab-1',
    client,
    framePacer,
    handlePageEvent: () => false,
    lastZoomResetUrlRef: { current: '' },
    pageId: 'page-1',
    pagePromptsSupported: false,
    resetBrowserZoomState: () => {},
    setAddressValue: () => {},
    setBusy: () => {},
    setDialog: () => {},
    setStreamStopped: () => {},
    streamRequest,
    worktreeId: 'wt-1'
  })

  return {
    acks,
    shownSeqs,
    layer0,
    layer1,
    emitData: (payload: unknown) => onData?.(payload),
    emitFrame: (frame: BrowserScreencastFrame) => onBinaryFrame?.(frame),
    unsubscribe
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

describe('assembleMobileBrowserScreencastRequest', () => {
  it('keeps HD mobile viewport at measured pane size while applying capture minimums separately', () => {
    const legacy = assembleMobileBrowserScreencastRequest(
      { width: 390, height: 200 },
      1,
      'mobile',
      MOBILE_VIEW_DEVICE_SCALE_FACTOR,
      false
    )
    const hd = assembleMobileBrowserScreencastRequest(
      { width: 390, height: 200 },
      1,
      'mobile',
      MOBILE_VIEW_DEVICE_SCALE_FACTOR,
      true
    )
    const hdRetina = assembleMobileBrowserScreencastRequest(
      { width: 390, height: 200 },
      3,
      'mobile',
      MOBILE_VIEW_DEVICE_SCALE_FACTOR,
      true
    )

    expect(hd?.viewportWidth).toBe(390)
    expect(hd?.viewportHeight).toBe(200)
    expect(hd?.viewportHeight).toBe(legacy?.viewportHeight)
    expect(hd?.maxWidth).toBe(390)
    expect(hd?.maxHeight).toBe(240)
    expect(hd?.deviceScaleFactor).toBe(1)

    expect(hdRetina?.viewportWidth).toBe(390)
    expect(hdRetina?.viewportHeight).toBe(200)
    expect(hdRetina?.maxWidth).toBe(1170)
    expect(hdRetina?.maxHeight).toBe(600)
    expect(hdRetina?.deviceScaleFactor).toBe(3)
  })
})

describe('subscribeMobileBrowserStream frame decode credit', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('acks a frame only after decode succeeds and flips the layer', async () => {
    vi.useFakeTimers()
    const h = createHarness()
    h.emitData({ type: 'ready', subscriptionId: 'sub-1', frameAck: true })
    h.emitFrame(urlFrame(1))

    expect(h.shownSeqs).toEqual([])
    expect(h.acks).toEqual([])

    const decodes = h.layer1.frameDecodes()
    expect(decodes).toHaveLength(1)
    decodes[0]!.deferred.resolve()
    await flushMicrotasks()

    expect(h.shownSeqs).toEqual([1])
    expect(h.acks).toEqual([{ subscriptionId: 'sub-1', seq: 1 }])

    h.unsubscribe()
  })

  it('returns frame credit on 3s decode timeout without displaying the failed frame and drains queued work', async () => {
    vi.useFakeTimers()
    const h = createHarness()
    h.emitData({ type: 'ready', subscriptionId: 'sub-1', frameAck: true })
    h.emitFrame(urlFrame(1))
    h.emitFrame(urlFrame(2))

    expect(h.layer1.frameDecodes()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(3_000)

    // Frame 1 timed out: credit returned without showing it, and frame 2 started decoding on layer 1.
    expect(h.shownSeqs).toEqual([])
    expect(h.acks).toEqual([{ subscriptionId: 'sub-1', seq: 1 }])
    const decodes = h.layer1.frameDecodes()
    expect(decodes).toHaveLength(2)

    decodes[1]!.deferred.resolve()
    await flushMicrotasks()

    expect(h.shownSeqs).toEqual([2])
    expect(h.acks).toEqual([
      { subscriptionId: 'sub-1', seq: 1 },
      { subscriptionId: 'sub-1', seq: 2 }
    ])

    h.unsubscribe()
  })

  it('replaces a queued frame without premature ack and decodes only the newest frame next', async () => {
    vi.useFakeTimers()
    const h = createHarness()
    h.emitData({ type: 'ready', subscriptionId: 'sub-1', frameAck: true })
    h.emitFrame(urlFrame(1))
    h.emitFrame(urlFrame(2))
    h.emitFrame(urlFrame(3))

    expect(h.acks).toEqual([])
    const firstDecodes = h.layer1.frameDecodes()
    expect(firstDecodes).toHaveLength(1)

    firstDecodes[0]!.deferred.resolve()
    await flushMicrotasks()

    expect(h.shownSeqs).toEqual([1])
    expect(h.acks).toEqual([{ subscriptionId: 'sub-1', seq: 1 }])

    // Layer 0 is now hidden and decodes frame 3 directly, skipping superseded frame 2.
    const nextDecode = h.layer0.frameDecodes().at(-1)!
    expect(nextDecode.src).toContain('000000000003')
    nextDecode.deferred.resolve()
    await flushMicrotasks()

    expect(h.shownSeqs).toEqual([1, 3])
    expect(h.acks).toEqual([
      { subscriptionId: 'sub-1', seq: 1 },
      { subscriptionId: 'sub-1', seq: 3 }
    ])

    h.unsubscribe()
  })

  it('ignores a decode completing after reconnect reset so stale frames never display or ack', async () => {
    vi.useFakeTimers()
    const h = createHarness()
    h.emitData({ type: 'ready', subscriptionId: 'sub-1', frameAck: true })
    h.emitFrame(urlFrame(1))

    const staleDecode = h.layer1.frameDecodes()[0]!
    expect(staleDecode).toBeDefined()

    // Reconnect starts a new subscription and resets the pacer before frame 1 finishes decoding.
    h.emitData({ type: 'ready', subscriptionId: 'sub-2', frameAck: true })
    staleDecode.deferred.resolve()
    await flushMicrotasks()

    expect(h.shownSeqs).toEqual([])
    expect(h.acks).toEqual([])

    h.emitFrame(urlFrame(10))
    const freshDecode = h.layer1.frameDecodes().at(-1)!
    expect(freshDecode.src).toContain('000000000010')
    freshDecode.deferred.resolve()
    await flushMicrotasks()

    expect(h.shownSeqs).toEqual([10])
    expect(h.acks).toEqual([{ subscriptionId: 'sub-2', seq: 10 }])

    h.unsubscribe()
  })
})
