import { useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { BROWSER_CHROME_ADDRESS_SLOT_ATTRIBUTE } from '../address-bar/browser-chrome-address-slot'

/** Compaction stages run in priority order (lowest priority folds first) so the address bar keeps room. */
export type BrowserChromeFoldStage =
  | 'extensions'
  | 'openExternal'
  | 'annotate'
  | 'forward'
  | 'reload'
  | 'back'

const BASE_FOLD_STAGES: readonly BrowserChromeFoldStage[] = [
  'annotate',
  'forward',
  'reload',
  'back'
]

/** Build the ordered fold stages for the active optional toolbar controls. */
export function buildBrowserChromeFoldStages({
  hasExtensions,
  hasOpenExternal
}: {
  hasExtensions: boolean
  hasOpenExternal: boolean
}): readonly BrowserChromeFoldStage[] {
  const stages: BrowserChromeFoldStage[] = []
  if (hasExtensions) {
    stages.push('extensions')
  }
  if (hasOpenExternal) {
    stages.push('openExternal')
  }
  stages.push(...BASE_FOLD_STAGES)
  return stages
}

/** Below this the host and path stop being readable, so lower-priority controls fold before the address shrinks further. */
export const BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX = 192

const SHORTFALL_EPSILON_PX = 0.5
// Require a tiny extra slack before unfolding so subpixel measurement jitter never oscillates.
const UNFOLD_HYSTERESIS_PX = 1

export type BrowserChromeRowMeasure = { address: number; overflow: number }

function shortfallOf(measure: BrowserChromeRowMeasure): number {
  return Math.max(0, BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX - measure.address) + measure.overflow
}

export function resolveNextBrowserChromeFoldLevel({
  level,
  stageCount,
  measure,
  unfoldSlack
}: {
  level: number
  stageCount: number
  measure: BrowserChromeRowMeasure
  unfoldSlack: readonly number[]
}): number {
  const shortfall = shortfallOf(measure)
  if (shortfall > SHORTFALL_EPSILON_PX && level < stageCount) {
    return level + 1
  }
  const slack = measure.address - BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX
  if (
    shortfall <= SHORTFALL_EPSILON_PX &&
    level > 0 &&
    slack >= Math.max(0, unfoldSlack[level - 1] ?? 0) + UNFOLD_HYSTERESIS_PX
  ) {
    return level - 1
  }
  return level
}

export type BrowserChromeFoldMemory = {
  /** Slack each folded stage needs before it may unfold, indexed by stage. */
  unfoldSlack: number[]
  pending: (BrowserChromeRowMeasure & { level: number }) | null
}

/** One measure-and-decide step; mutates memory and returns the level to render next. */
export function advanceBrowserChromeFold({
  level,
  stageCount,
  measure,
  memory
}: {
  level: number
  stageCount: number
  measure: BrowserChromeRowMeasure
  memory: BrowserChromeFoldMemory
}): number {
  const pending = memory.pending
  if (pending && pending.level === level) {
    // Why: count the shortfall that forced the fold, not just the width delta; a row can overflow
    // (e.g. a rounding pixel at fractional DPI) while the address is wide, and unfolding then ping-pongs into React #185.
    memory.unfoldSlack[level - 1] =
      measure.address - BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX + shortfallOf(pending)
    memory.pending = null
  }
  const nextLevel = resolveNextBrowserChromeFoldLevel({
    level,
    stageCount,
    measure,
    unfoldSlack: memory.unfoldSlack
  })
  if (nextLevel > level) {
    memory.pending = { ...measure, level: nextLevel }
  }
  return nextLevel
}

function measureRow(row: HTMLElement | null): BrowserChromeRowMeasure | null {
  const slot = row?.querySelector(`[${BROWSER_CHROME_ADDRESS_SLOT_ATTRIBUTE}]`)
  // Why: a hidden pane measures zero; folding everything there would flash on reveal.
  if (!row || !slot || row.clientWidth === 0) {
    return null
  }
  return {
    address: slot.getBoundingClientRect().width,
    overflow: Math.max(0, row.scrollWidth - row.clientWidth)
  }
}

/** Remember the slack each fold needs back; unfold only with that much to avoid resize loops and repeated full resets. */
export function useBrowserChromeToolFold(
  rowRef: RefObject<HTMLElement | null>,
  stages: readonly BrowserChromeFoldStage[]
): ReadonlySet<BrowserChromeFoldStage> {
  const stagesKey = stages.join(',')
  const [foldedCount, setFoldedCount] = useState(0)
  const level = Math.min(foldedCount, stages.length)
  const memoryRef = useRef<BrowserChromeFoldMemory & { stagesKey: string }>({
    stagesKey,
    unfoldSlack: [],
    pending: null
  })

  const check = useEffectEvent(() => {
    if (memoryRef.current.stagesKey !== stagesKey) {
      memoryRef.current = { stagesKey, unfoldSlack: [], pending: null }
    }
    const measure = measureRow(rowRef.current)
    if (!measure) {
      return
    }
    const nextLevel = advanceBrowserChromeFold({
      level,
      stageCount: stages.length,
      measure,
      memory: memoryRef.current
    })
    if (nextLevel !== level) {
      setFoldedCount(nextLevel)
    }
  })

  // Why layout effect: each fold step re-measures before paint, so a squeeze never flashes clipped.
  useLayoutEffect(() => {
    check()
  }, [level, stagesKey])

  useLayoutEffect(() => {
    const row = rowRef.current
    const slot = row?.querySelector(`[${BROWSER_CHROME_ADDRESS_SLOT_ATTRIBUTE}]`)
    if (!row || typeof ResizeObserver === 'undefined') {
      return
    }
    // Observe row and slot: tool changes resize the slot, but overflow can continue after it reaches zero.
    const observer = new ResizeObserver(() => check())
    observer.observe(row)
    if (slot) {
      observer.observe(slot)
    }
    return () => observer.disconnect()
  }, [rowRef])

  return new Set(stages.slice(0, level))
}
