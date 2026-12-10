import { describe, expect, it } from 'vitest'
import { readCaptureViewport } from './cdp-capture-scale'

// Page.getLayoutMetrics of an unzoomed page on a display with device scale factor 1.
function metrics(width: number, height: number) {
  return {
    cssContentSize: { width, height: 4000 },
    cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: width, clientHeight: height },
    visualViewport: { clientWidth: width }
  }
}

const WINDOW = { width: 2560, height: 1392 }

describe('readCaptureViewport', () => {
  it.each([
    ['viewport taller than the window', [1000, 1600], WINDOW, [1000, 1392], 1392 / 1600],
    ['viewport wider than the window', [3000, 900], WINDOW, [2560, 900], 2560 / 3000],
    ['viewport inside the window', [1000, 700], WINDOW, [1000, 700], null],
    ['top-level page without a host window', [1000, 1600], null, [1000, 1600], null]
  ])('%s', (_case, [width, height], window, [surfaceWidth, surfaceHeight], viewportClipScale) => {
    const capture = readCaptureViewport(metrics(width, height), 1, window)
    expect(capture?.surface).toEqual({ width: surfaceWidth, height: surfaceHeight })
    expect(capture?.viewportClipScale).toBe(viewportClipScale)
  })
})
