import { describe, expect, it } from 'vitest'
import {
  BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX,
  resolveNextBrowserChromeFoldLevel
} from './use-browser-chrome-tool-fold'

describe('resolveNextBrowserChromeFoldLevel', () => {
  it('folds step by step when the address slot falls below its minimum width or the row overflows', () => {
    expect(
      resolveNextBrowserChromeFoldLevel({
        level: 0,
        stageCount: 4,
        measure: { address: BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX - 10, overflow: 0 },
        freedWidths: []
      })
    ).toBe(1)

    expect(
      resolveNextBrowserChromeFoldLevel({
        level: 2,
        stageCount: 4,
        measure: { address: BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX, overflow: 8 },
        freedWidths: [28, 28]
      })
    ).toBe(3)

    expect(
      resolveNextBrowserChromeFoldLevel({
        level: 4,
        stageCount: 4,
        measure: { address: 100, overflow: 20 },
        freedWidths: [28, 28, 28, 28]
      })
    ).toBe(4)
  })

  it('holds the folded level until slack clears the freed width plus hysteresis, preventing resize oscillation', () => {
    // Exactly at freed width (28px): stays folded so subpixel jitter cannot bounce.
    expect(
      resolveNextBrowserChromeFoldLevel({
        level: 1,
        stageCount: 4,
        measure: { address: BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX + 28, overflow: 0 },
        freedWidths: [28]
      })
    ).toBe(1)

    // Once slack clears freed width + 1px hysteresis, unfolds one stage.
    expect(
      resolveNextBrowserChromeFoldLevel({
        level: 1,
        stageCount: 4,
        measure: { address: BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX + 29, overflow: 0 },
        freedWidths: [28]
      })
    ).toBe(0)
  })
})
