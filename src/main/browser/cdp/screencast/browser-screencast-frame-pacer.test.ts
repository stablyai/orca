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
