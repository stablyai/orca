import { afterEach, expect, it, vi } from 'vitest'
import { decodeBrowserScreencastFrame } from '../../../../shared/browser/screencast/browser-screencast-protocol'
import { createBrowserScreencastFramePacer } from './browser-screencast-frame-pacer'
import type { BrowserScreencastOptions } from './browser-screencast-stream-types'

afterEach(() => {
  vi.useRealTimers()
})

it('keeps a clean mark on the frames that follow it, including one that replaces it while throttled', () => {
  vi.useFakeTimers()
  const sent: (number | undefined)[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pacer reads only these options.
  const options = {
    format: 'jpeg',
    minFrameIntervalMs: 100,
    onFrame: (bytes: Uint8Array) => {
      sent.push(decodeBrowserScreencastFrame(bytes)?.metadata.cleanMark)
    }
  } as BrowserScreencastOptions
  const pacer = createBrowserScreencastFramePacer({
    sendCommand: async () => undefined,
    options,
    isClosed: () => false,
    isStopping: () => false,
    readZoomFactor: () => 1
  })
  const image = new Uint8Array([1])

  pacer.queueFrame({ metadata: {}, image })
  pacer.queueFrame({ metadata: { cleanMark: 7 }, image })
  pacer.queueFrame({ metadata: {}, image })
  vi.advanceTimersByTime(100)

  expect(sent).toEqual([undefined, 7])
})

it('paces duplicate live frame ACKs without delaying a subsequent changed frame', () => {
  vi.useFakeTimers()
  const acks: number[] = []
  const sent: number[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pacer reads only these options.
  const options = {
    format: 'jpeg',
    minFrameIntervalMs: 100,
    onFrame: (bytes: Uint8Array) => {
      sent.push(decodeBrowserScreencastFrame(bytes)?.seq ?? -1)
      return true
    }
  } as BrowserScreencastOptions
  const pacer = createBrowserScreencastFramePacer({
    sendCommand: async (_method, params) => {
      acks.push(Number(params.sessionId))
    },
    options,
    isClosed: () => false,
    isStopping: () => false,
    readZoomFactor: () => 1
  })
  const imageA = new Uint8Array([1, 2, 3])
  const imageB = new Uint8Array([4, 5, 6])

  // Snapshot emits without rawBase64; first duplicate live frame warms raw cache and ACKs at 100ms.
  pacer.queueFrame({ metadata: {}, image: imageA })
  expect(sent).toEqual([0])

  vi.advanceTimersByTime(100)
  pacer.queueFrame({
    metadata: {},
    image: imageA,
    sessionId: 1,
    rawBase64: 'AQID',
    rawMetadata: {}
  })
  expect(sent).toEqual([0])
  expect(acks).toEqual([1])
  expect(pacer.isDuplicateRawLiveFrame('AQID', {})).toBe(true)

  // Multiple duplicates arriving within the interval (even with the same sessionId) wait until the pacing tick and each gets an ACK.
  vi.advanceTimersByTime(10)
  pacer.paceDuplicateAck(2)
  vi.advanceTimersByTime(10)
  pacer.paceDuplicateAck(2)
  expect(acks).toEqual([1])

  vi.advanceTimersByTime(79)
  expect(acks).toEqual([1])
  vi.advanceTimersByTime(1)
  expect(acks).toEqual([1, 2, 2])

  // A real changed frame 5ms after a suppressed duplicate still emits immediately without artificial delay.
  vi.advanceTimersByTime(5)
  pacer.queueFrame({ metadata: {}, image: imageB, sessionId: 3 })
  expect(sent).toEqual([0, 1])
  expect(acks).toEqual([1, 2, 2, 3])
})
