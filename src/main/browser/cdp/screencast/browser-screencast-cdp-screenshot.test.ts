import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureScreencastCdpScreenshot } from './browser-screencast-cdp-screenshot'
import type { BrowserScreencastOptions } from './browser-screencast-stream-types'

const TALL_DISPLAY_OPTIONS: BrowserScreencastOptions = {
  format: 'jpeg',
  quality: 80,
  maxWidth: 3840,
  maxHeight: 2160,
  viewportWidth: 1200,
  viewportHeight: 1300,
  deviceScaleFactor: 2,
  everyNthFrame: 1,
  minFrameIntervalMs: 33,
  onFrame: () => {},
  holdPaint: () => () => {}
}

function layoutMetrics(pageX: number, pageY: number) {
  return { cssVisualViewport: { pageX, pageY, zoom: 1 } }
}

describe('captureScreencastCdpScreenshot over-cap scroll verification', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps the captured frame when a timed-out post-capture scroll read recovers aligned', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)

    let metricsRead = 0
    let captures = 0
    const result = await captureScreencastCdpScreenshot(
      TALL_DISPLAY_OPTIONS,
      async (method) => {
        if (method === 'Page.getLayoutMetrics') {
          metricsRead += 1
          if (metricsRead === 2) {
            vi.advanceTimersByTime(1_000)
            throw new Error('Timed out while running Page.getLayoutMetrics.')
          }
          return layoutMetrics(0, 0)
        }
        if (method === 'Page.captureScreenshot') {
          captures += 1
          vi.advanceTimersByTime(1_100)
          return { data: `frame-${captures}` }
        }
        throw new Error(`Unexpected method: ${method}`)
      },
      () => false
    )

    expect(result).toBe('frame-1')
  })

  it('rejects a misaligned frame and recaptures when the retried post-capture read shows scroll moved', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)

    let metricsRead = 0
    const capturedClipY: unknown[] = []
    const result = await captureScreencastCdpScreenshot(
      TALL_DISPLAY_OPTIONS,
      async (method, params) => {
        if (method === 'Page.getLayoutMetrics') {
          metricsRead += 1
          if (metricsRead === 1) {
            return layoutMetrics(0, 0)
          }
          if (metricsRead === 2) {
            vi.advanceTimersByTime(1_000)
            throw new Error('Timed out while running Page.getLayoutMetrics.')
          }
          return layoutMetrics(0, 240)
        }
        if (method === 'Page.captureScreenshot') {
          const clip = params?.clip
          capturedClipY.push(clip && typeof clip === 'object' && 'y' in clip ? clip.y : undefined)
          return { data: `frame-${capturedClipY.length}` }
        }
        throw new Error(`Unexpected method: ${method}`)
      },
      () => false
    )

    expect(result).toBe('frame-2')
    expect(capturedClipY).toEqual([0, 240])
  })
})
