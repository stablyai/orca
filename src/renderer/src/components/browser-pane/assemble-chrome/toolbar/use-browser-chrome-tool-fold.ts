import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { BROWSER_CHROME_ADDRESS_SLOT_ATTRIBUTE } from '../address-bar/browser-chrome-address-slot'

/** Compaction stages run in priority order (lowest priority folds first) so the address bar keeps room. */
export type BrowserChromeFoldStage = 'extensions' | 'annotate' | 'forward' | 'reload' | 'back'

/** Below this the host and path stop being readable, so lower-priority controls fold before the address shrinks further. */
export const BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX = 192

const SHORTFALL_EPSILON_PX = 0.5
// Require a tiny extra slack before unfolding so subpixel measurement jitter never oscillates.
const UNFOLD_HYSTERESIS_PX = 1

export type BrowserChromeRowMeasure = { address: number; overflow: number }

export function resolveNextBrowserChromeFoldLevel({
  level,
  stageCount,
  measure,
  freedWidths
}: {
  level: number
  stageCount: number
  measure: BrowserChromeRowMeasure
  freedWidths: readonly number[]
}): number {
  const shortfall =
    Math.max(0, BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX - measure.address) + measure.overflow
  if (shortfall > SHORTFALL_EPSILON_PX && level < stageCount) {
    return level + 1
  }
  const slack = measure.address - BROWSER_CHROME_ADDRESS_MIN_WIDTH_PX
  if (
    shortfall <= SHORTFALL_EPSILON_PX &&
    level > 0 &&
    slack >= Math.max(0, freedWidths[level - 1] ?? 0) + UNFOLD_HYSTERESIS_PX
  ) {
    return level - 1
  }
  return level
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

/** Remember the width each fold freed; unfold only with that much slack to avoid resize loops and repeated full resets. */
export function useBrowserChromeToolFold(
  rowRef: RefObject<HTMLElement | null>,
  stages: readonly BrowserChromeFoldStage[]
): ReadonlySet<BrowserChromeFoldStage> {
  const stagesKey = stages.join(',')
  const [foldedCount, setFoldedCount] = useState(0)
  const level = Math.min(foldedCount, stages.length)
  const freedRef = useRef<{ stagesKey: string; widths: number[] }>({ stagesKey, widths: [] })
  const pendingRef = useRef<(BrowserChromeRowMeasure & { level: number }) | null>(null)

  const checkRef = useRef<() => void>(() => {})
  checkRef.current = () => {
    if (freedRef.current.stagesKey !== stagesKey) {
      freedRef.current = { stagesKey, widths: [] }
      pendingRef.current = null
    }
    const measure = measureRow(rowRef.current)
    if (!measure) {
      return
    }
    const freed = freedRef.current.widths
    const pending = pendingRef.current
    if (pending && pending.level === level) {
      freed[level - 1] = measure.address - pending.address + (pending.overflow - measure.overflow)
      pendingRef.current = null
    }
    const nextLevel = resolveNextBrowserChromeFoldLevel({
      level,
      stageCount: stages.length,
      measure,
      freedWidths: freed
    })
    if (nextLevel > level) {
      pendingRef.current = { ...measure, level: nextLevel }
      setFoldedCount(nextLevel)
      return
    }
    if (nextLevel < level) {
      setFoldedCount(nextLevel)
    }
  }

  // Why layout effect: each fold step re-measures before paint, so a squeeze never flashes clipped.
  useLayoutEffect(() => {
    checkRef.current()
  }, [level, stagesKey])

  useLayoutEffect(() => {
    const row = rowRef.current
    const slot = row?.querySelector(`[${BROWSER_CHROME_ADDRESS_SLOT_ATTRIBUTE}]`)
    if (!row || typeof ResizeObserver === 'undefined') {
      return
    }
    // Observe row and slot: tool changes resize the slot, but overflow can continue after it reaches zero.
    const observer = new ResizeObserver(() => checkRef.current())
    observer.observe(row)
    if (slot) {
      observer.observe(slot)
    }
    return () => observer.disconnect()
  }, [rowRef])

  return new Set(stages.slice(0, level))
}
