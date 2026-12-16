// Tracks rendered device pixels (CSS size × devicePixelRatio, including Electron zoom) outside React
// using one shared ResizeObserver and one shared DPR watcher, publishing only discrete null/small/large
// buckets independently of the caller's requested size prop.
import type { BotPictureSize } from './bot-mascot-look'

export type MascotTileSizeCategory = BotPictureSize | null

const SMALL_OUTFIT_TILE_PX = 96

type ObservedTile = {
  maxSide: number
  category: MascotTileSizeCategory
  onCategory: (next: MascotTileSizeCategory) => void
}

const observedTiles = new Map<Element, ObservedTile>()
let sharedResizeObserver: ResizeObserver | null = null
let currentDpr = readDevicePixelRatio()
let stopDprWatch: (() => void) | null = null

function readDevicePixelRatio(): number {
  return typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1
}

function classifyMaxSide(maxSide: number): MascotTileSizeCategory {
  if (maxSide <= 0) {
    return null
  }
  return maxSide * currentDpr > SMALL_OUTFIT_TILE_PX ? 'large' : 'small'
}

function publishIfChanged(record: ObservedTile): void {
  const next = classifyMaxSide(record.maxSide)
  if (next === record.category) {
    return
  }
  record.category = next
  record.onCategory(next)
}

function startDprWatch(): void {
  if (typeof window === 'undefined' || stopDprWatch) {
    return
  }
  let media: MediaQueryList | null = null
  const armMedia = (): void => {
    media?.removeEventListener('change', notifyDprChange)
    media =
      typeof window.matchMedia === 'function'
        ? window.matchMedia(`(resolution: ${String(currentDpr)}dppx)`)
        : null
    media?.addEventListener('change', notifyDprChange)
  }
  const notifyDprChange = (): void => {
    const next = readDevicePixelRatio()
    if (next === currentDpr) {
      return
    }
    currentDpr = next
    armMedia()
    for (const record of observedTiles.values()) {
      publishIfChanged(record)
    }
  }
  currentDpr = readDevicePixelRatio()
  armMedia()
  window.addEventListener('resize', notifyDprChange)
  stopDprWatch = () => {
    media?.removeEventListener('change', notifyDprChange)
    media = null
    window.removeEventListener('resize', notifyDprChange)
    stopDprWatch = null
  }
}

function ensureResizeObserver(): ResizeObserver | null {
  if (typeof ResizeObserver === 'undefined') {
    return null
  }
  if (!sharedResizeObserver) {
    sharedResizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const record = observedTiles.get(entry.target)
        if (!record) {
          continue
        }
        const box = entry.borderBoxSize?.[0]
        const maxSide = box
          ? Math.max(box.inlineSize, box.blockSize)
          : Math.max(entry.contentRect.width, entry.contentRect.height)
        // Store 0 and publish null when hidden/collapsed so off-screen rows suspend manifest/sheet work.
        record.maxSide = Math.max(maxSide, 0)
        publishIfChanged(record)
      }
    })
  }
  return sharedResizeObserver
}

/** Observes `element` with the shared ResizeObserver and DPR watcher, notifying `onCategory` only
 *  when the measured `null | 'small' | 'large'` bucket changes (independent of caller `size` prop). */
export function observeMascotTileSizeCategory(
  element: HTMLElement,
  onCategory: (next: MascotTileSizeCategory) => void,
  measureOnAttach: boolean
): () => void {
  const observer = ensureResizeObserver()
  if (!observer) {
    return () => {}
  }
  const record: ObservedTile = { maxSide: 0, category: null, onCategory }
  observedTiles.set(element, record)
  startDprWatch()
  if (measureOnAttach) {
    record.maxSide = Math.max(element.offsetWidth, element.offsetHeight)
    publishIfChanged(record)
  }
  observer.observe(element)
  return () => {
    observedTiles.delete(element)
    sharedResizeObserver?.unobserve(element)
    if (observedTiles.size === 0) {
      sharedResizeObserver?.disconnect()
      sharedResizeObserver = null
      stopDprWatch?.()
    }
  }
}
