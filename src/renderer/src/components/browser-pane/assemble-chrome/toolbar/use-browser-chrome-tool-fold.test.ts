import { describe, expect, it } from 'vitest'
import {
  BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX,
  advanceBrowserChromeFold,
  buildBrowserChromeFoldStages,
  type BrowserChromeFoldMemory
} from './use-browser-chrome-tool-fold'

describe('buildBrowserChromeFoldStages', () => {
  it('omits optional stages when neither extensions nor openExternal is present', () => {
    expect(buildBrowserChromeFoldStages({ hasExtensions: false, hasOpenExternal: false })).toEqual([
      'annotate',
      'forward',
      'reload',
      'back'
    ])
  })

  it('folds openExternal before annotate and navigation controls', () => {
    expect(buildBrowserChromeFoldStages({ hasExtensions: false, hasOpenExternal: true })).toEqual([
      'openExternal',
      'annotate',
      'forward',
      'reload',
      'back'
    ])
  })

  it('folds extensions first and openExternal second when both are present', () => {
    expect(buildBrowserChromeFoldStages({ hasExtensions: true, hasOpenExternal: true })).toEqual([
      'extensions',
      'openExternal',
      'annotate',
      'forward',
      'reload',
      'back'
    ])
  })
})

describe('advanceBrowserChromeFold', () => {
  it('folds openExternal before annotate and navigation, then unfolds in reverse with hysteresis', () => {
    const stages = buildBrowserChromeFoldStages({
      hasExtensions: false,
      hasOpenExternal: true
    })
    const memory: BrowserChromeFoldMemory = { unfoldSlack: [], pending: null }

    // Address shrinks 12px below minimum -> folds stage 0 (openExternal).
    let level = advanceBrowserChromeFold({
      level: 0,
      stageCount: stages.length,
      measure: { address: BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX - 12, overflow: 0 },
      memory
    })
    expect(level).toBe(1)
    expect(stages.slice(0, level)).toEqual(['openExternal'])

    // Reclaiming 28px from openExternal still leaves address 4px short -> folds stage 1 (annotate).
    // Pending shortfall was 12px; new address is min - 4, so unfoldSlack[0] = -4 + 12 = 8px.
    level = advanceBrowserChromeFold({
      level,
      stageCount: stages.length,
      measure: { address: BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX - 4, overflow: 0 },
      memory
    })
    expect(level).toBe(2)
    expect(stages.slice(0, level)).toEqual(['openExternal', 'annotate'])

    // Reclaiming 28px from annotate brings address to min + 24px -> unfoldSlack[1] = 24 + 4 = 28px.
    level = advanceBrowserChromeFold({
      level,
      stageCount: stages.length,
      measure: { address: BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX + 24, overflow: 0 },
      memory
    })
    expect(level).toBe(2)

    // Still below unfoldSlack[1] + 1px hysteresis (29px) -> stays folded.
    level = advanceBrowserChromeFold({
      level,
      stageCount: stages.length,
      measure: { address: BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX + 28, overflow: 0 },
      memory
    })
    expect(level).toBe(2)

    // Crossing 29px slack unfolds annotate, leaving only openExternal folded.
    level = advanceBrowserChromeFold({
      level,
      stageCount: stages.length,
      measure: { address: BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX + 29, overflow: 0 },
      memory
    })
    expect(level).toBe(1)
    expect(stages.slice(0, level)).toEqual(['openExternal'])

    // Crossing unfoldSlack[0] + 1px hysteresis (9px) unfolds openExternal.
    level = advanceBrowserChromeFold({
      level,
      stageCount: stages.length,
      measure: { address: BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX + 9, overflow: 0 },
      memory
    })
    expect(level).toBe(0)
  })
})
