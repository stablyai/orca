import { afterEach, expect, it, vi } from 'vitest'
import { createBrowserScreencastMotionQuality } from './browser-screencast-motion-quality'
import type { BrowserScreencastOptions } from './browser-screencast-stream-types'

afterEach(() => vi.useRealTimers())

it('keeps the full HD budget on a clear link and restores it before sharpening after motion', () => {
  vi.useFakeTimers()
  const options: BrowserScreencastOptions = {
    format: 'jpeg',
    quality: 84,
    maxWidth: 1920,
    maxHeight: 1080,
    everyNthFrame: 1,
    minFrameIntervalMs: 33,
    hd: true,
    holdPaint: () => () => {},
    onFrame: () => {}
  }
  let backlogged = false
  const sharpBudgets: number[][] = []
  const quality = createBrowserScreencastMotionQuality({
    options,
    isBacklogged: () => backlogged,
    restartScreencast: () => {},
    sendSharpFrame: () => sharpBudgets.push([options.quality, options.maxWidth, options.maxHeight])
  })

  quality.noteLiveFrame({ width: 1920, height: 1080 })
  vi.advanceTimersByTime(150)
  expect(sharpBudgets).toEqual([[84, 1920, 1080]])

  backlogged = true
  quality.noteLiveFrame({ width: 1920, height: 1080 })
  vi.advanceTimersByTime(33)
  quality.noteLiveFrame({ width: 1920, height: 1080 })
  expect(options).toMatchObject({ quality: 50, maxWidth: 960, maxHeight: 540 })
  vi.advanceTimersByTime(100)
  quality.noteLiveFrame({ width: 960, height: 540 })
  vi.advanceTimersByTime(100)
  expect(sharpBudgets).toHaveLength(1)
  vi.advanceTimersByTime(50)
  expect(sharpBudgets).toEqual([
    [84, 1920, 1080],
    [84, 1920, 1080]
  ])

  quality.noteLiveFrame({ width: 1920, height: 1080 })
  quality.dispose()
  vi.runOnlyPendingTimers()
  expect(sharpBudgets).toHaveLength(2)
})
