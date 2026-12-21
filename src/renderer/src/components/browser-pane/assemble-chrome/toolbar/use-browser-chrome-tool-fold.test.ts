import { describe, expect, it } from 'vitest'
import {
  advanceBrowserChromeFold,
  BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX,
  resolveNextBrowserChromeFoldLevel,
  type BrowserChromeFoldMemory,
  type BrowserChromeRowMeasure
} from './use-browser-chrome-tool-fold'

describe('resolveNextBrowserChromeFoldLevel', () => {
  it('folds step by step when the address slot falls below its minimum width or the row overflows', () => {
    expect(
      resolveNextBrowserChromeFoldLevel({
        level: 0,
        stageCount: 4,
        measure: { address: BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX - 10, overflow: 0 },
        unfoldSlack: []
      })
    ).toBe(1)

    expect(
      resolveNextBrowserChromeFoldLevel({
        level: 2,
        stageCount: 4,
        measure: { address: BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX, overflow: 8 },
        unfoldSlack: [28, 28]
      })
    ).toBe(3)

    expect(
      resolveNextBrowserChromeFoldLevel({
        level: 4,
        stageCount: 4,
        measure: { address: 100, overflow: 20 },
        unfoldSlack: [28, 28, 28, 28]
      })
    ).toBe(4)
  })

  it('holds the folded level until slack clears the recorded unfold slack plus hysteresis, preventing resize oscillation', () => {
    // Exactly at the recorded slack (28px): stays folded so subpixel jitter cannot bounce.
    expect(
      resolveNextBrowserChromeFoldLevel({
        level: 1,
        stageCount: 4,
        measure: { address: BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX + 28, overflow: 0 },
        unfoldSlack: [28]
      })
    ).toBe(1)

    // Once slack clears it + 1px hysteresis, unfolds one stage.
    expect(
      resolveNextBrowserChromeFoldLevel({
        level: 1,
        stageCount: 4,
        measure: { address: BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX + 29, overflow: 0 },
        unfoldSlack: [28]
      })
    ).toBe(0)
  })
})

describe('advanceBrowserChromeFold', () => {
  const STAGE_COUNT = 5
  const TOOL_WIDTH = 28

  // Each layout-effect pass is one step; a fixed geometry must settle well before React's 50-update limit.
  function settle(measureAt: (level: number) => BrowserChromeRowMeasure): number[] {
    const memory: BrowserChromeFoldMemory = { unfoldSlack: [], pending: null }
    const levels = [0]
    for (let step = 0; step < 50; step++) {
      const level = levels.at(-1)!
      const next = advanceBrowserChromeFold({
        level,
        stageCount: STAGE_COUNT,
        measure: measureAt(level),
        memory
      })
      if (next === level) {
        return levels
      }
      levels.push(next)
    }
    throw new Error(`fold never settled: ${levels.join(' -> ')}`)
  }

  it('settles when the row overflows by a pixel the wide address cannot absorb', () => {
    // Fractional DPI: scrollWidth rounds 1px past clientWidth until the first stage folds away.
    const levels = settle((level) => ({
      address: 400 - (STAGE_COUNT - level) * TOOL_WIDTH,
      overflow: level === 0 ? 1 : 0
    }))
    expect(levels).toEqual([0, 1])
  })

  it('still folds and settles when the address is genuinely squeezed', () => {
    const levels = settle((level) => {
      const room = 260 - (STAGE_COUNT - level) * TOOL_WIDTH
      return { address: Math.max(0, room), overflow: Math.max(0, -room) }
    })
    expect(levels).toEqual([0, 1, 2, 3])
  })
})
