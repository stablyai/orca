import { useLayoutEffect, useState } from 'react'
import { measureElement, type VirtualItem, type Virtualizer } from '@tanstack/react-virtual'
import { useNativeChatViewMemory } from '../../pane/ownership/native-chat-view-memory'
import {
  createMermaidRowSizeTracker,
  type MermaidRowSizeTracker
} from './native-chat-mermaid-row-sizes'

const KEPT_ROW_SIZE_SETS = 1
export type KeptRowSizes = { width: number | undefined; rows: VirtualItem[] }

type VirtualizerHandle = Virtualizer<HTMLDivElement, Element>

// Tracked per virtualizer instance outside React so slot swaps can seed kept heights before
// `getVirtualItems()` and row ref measurements run, avoiding forced layouts on first paint.
const virtualizerTranscriptKey = new WeakMap<VirtualizerHandle, string | undefined>()
const checkedTranscriptKey = new WeakMap<VirtualizerHandle, string | undefined>()
const pendingSeededKeys = new WeakMap<VirtualizerHandle, Set<VirtualItem['key']>>()
const outgoingSwapRows = new WeakMap<VirtualizerHandle, VirtualItem[]>()
const lastCommittedWidth = new WeakMap<VirtualizerHandle, number | undefined>()
const lastCommittedVirtualItems = new WeakMap<VirtualizerHandle, readonly VirtualItem[]>()
const mermaidRowSizeTrackers = new WeakMap<VirtualizerHandle, MermaidRowSizeTracker>()

function mermaidRowSizeTracker(instance: VirtualizerHandle): MermaidRowSizeTracker {
  let tracker = mermaidRowSizeTrackers.get(instance)
  if (!tracker) {
    tracker = createMermaidRowSizeTracker()
    mermaidRowSizeTrackers.set(instance, tracker)
  }
  return tracker
}

export function mermaidDiagramCountChanged(
  instance: VirtualizerHandle,
  key: VirtualItem['key']
): boolean {
  return mermaidRowSizeTrackers.get(instance)?.diagramCountChanged(key) === true
}

/** Discard Mermaid diagram baselines for rows that left the transcript while keeping active ones. */
export function retainMermaidRowSizes(
  instance: VirtualizerHandle,
  keys: ReadonlySet<VirtualItem['key']>
): void {
  mermaidRowSizeTrackers.get(instance)?.retain(keys)
}

function measuredRowsExcludingUnverifiedSeeds(
  virtualizer: VirtualizerHandle,
  items: readonly VirtualItem[]
): VirtualItem[] {
  const pending = pendingSeededKeys.get(virtualizer)
  return items.filter((item) => virtualizer.itemSizeCache.has(item.key) && !pending?.has(item.key))
}

/** Reads the current tab's kept row heights across mounts and slot swaps. */
export function useNativeChatKeptRowSizesState(
  spacingScale: number,
  transcriptKey: string | undefined
): {
  kept: KeptRowSizes | undefined
  keepRows: (value: KeptRowSizes | undefined) => void
  initialMeasurementsCache: VirtualItem[]
} {
  const keptRows = useNativeChatViewMemory<KeptRowSizes>(
    `row-sizes:${spacingScale}`,
    KEPT_ROW_SIZE_SETS
  )
  const [keptState, setKeptState] = useState(() => ({
    key: transcriptKey,
    kept: keptRows.saved
  }))
  let kept = keptState.kept
  if (keptState.key !== transcriptKey) {
    kept = keptRows.saved
    setKeptState({ key: transcriptKey, kept })
  }
  const [initialMeasurementsCache] = useState(() => kept?.rows.slice() ?? [])
  return { kept, keepRows: keptRows.write, initialMeasurementsCache }
}

/**
 * Wraps TanStack's default `measureElement` to retire each seeded key only once it receives
 * a real ResizeObserver measurement (`entry !== undefined`), and feeds each measurement to the
 * row's Mermaid size tracker.
 */
export function measureNativeChatRowElement(
  element: Element,
  entry: ResizeObserverEntry | undefined,
  instance: VirtualizerHandle
): number {
  const key = instance.options.getItemKey(instance.indexFromElement(element))
  if (entry !== undefined && !instance.options.useCachedMeasurements) {
    const pending = pendingSeededKeys.get(instance)
    if (pending && pending.size > 0) {
      pending.delete(key)
    }
  }
  const size = measureElement(element, entry, instance)
  mermaidRowSizeTracker(instance).noteMeasurement(
    key,
    element,
    instance.itemSizeCache.get(key) !== size
  )
  return size
}

/**
 * Seeds the shared virtualizer with the incoming chat's kept heights on a slot swap before
 * `getVirtualItems()` and row measurement refs execute.
 */
export function syncVirtualizerKeptRowSizesOnSwap(
  virtualizer: VirtualizerHandle,
  transcriptKey: string | undefined,
  kept: KeptRowSizes | undefined
): void {
  if (!virtualizerTranscriptKey.has(virtualizer)) {
    virtualizerTranscriptKey.set(virtualizer, transcriptKey)
    if (kept && kept.rows.length > 0) {
      pendingSeededKeys.set(virtualizer, new Set(kept.rows.map((row) => row.key)))
    }
    return
  }
  if (virtualizerTranscriptKey.get(virtualizer) === transcriptKey) {
    return
  }
  virtualizerTranscriptKey.set(virtualizer, transcriptKey)
  checkedTranscriptKey.delete(virtualizer)
  mermaidRowSizeTrackers.delete(virtualizer)
  outgoingSwapRows.set(
    virtualizer,
    measuredRowsExcludingUnverifiedSeeds(
      virtualizer,
      lastCommittedVirtualItems.get(virtualizer) ?? []
    )
  )
  virtualizer.itemSizeCache.clear()
  virtualizer.measurementsCache = kept?.rows.slice() ?? []
  if (kept && kept.rows.length > 0) {
    const seeded = new Set<VirtualItem['key']>()
    for (const row of kept.rows) {
      virtualizer.itemSizeCache.set(row.key, row.size)
      seeded.add(row.key)
    }
    pendingSeededKeys.set(virtualizer, seeded)
  } else {
    pendingSeededKeys.delete(virtualizer)
  }
}

/**
 * Validates kept heights once per data swap (never on Activity reveal), drops any unmeasured
 * seeded keys that leave the visible range before ResizeObserver fires, and persists measured
 * visible rows on swap, hide, or unmount.
 */
export function useNativeChatKeptRowSizesEffects({
  kept,
  keepRows,
  transcriptKey,
  scrollRef,
  virtualizer,
  virtualItems
}: {
  kept: KeptRowSizes | undefined
  keepRows: (value: KeptRowSizes | undefined) => void
  transcriptKey: string | undefined
  scrollRef: React.RefObject<HTMLDivElement | null>
  virtualizer: VirtualizerHandle
  virtualItems: readonly VirtualItem[]
}): void {
  useLayoutEffect(() => {
    const width = scrollRef.current?.clientWidth
    lastCommittedWidth.set(virtualizer, width)
    // Run the kept-height validation once per data swap (transcriptKey), never on Activity reveal.
    if (
      checkedTranscriptKey.has(virtualizer) &&
      checkedTranscriptKey.get(virtualizer) === transcriptKey
    ) {
      return
    }
    checkedTranscriptKey.set(virtualizer, transcriptKey)
    if (!kept) {
      return
    }
    // Before the first paint: drop kept heights unless every kept row mounted again at the same width.
    const mounted = new Set(virtualizer.getVirtualItems().map((item) => item.key))
    if (width !== kept.width || kept.rows.some((item) => !mounted.has(item.key))) {
      pendingSeededKeys.delete(virtualizer)
      virtualizer.measure()
    }
  }, [kept, scrollRef, transcriptKey, virtualizer])

  // Keep the latest committed visible range so slot swaps save only visible rows, not full measured history.
  useLayoutEffect(() => {
    lastCommittedVirtualItems.set(virtualizer, virtualItems)
  }, [virtualItems, virtualizer])

  // Any seeded row that leaves the range before receiving a ResizeObserver measurement loses its kept size.
  useLayoutEffect(() => {
    const pending = pendingSeededKeys.get(virtualizer)
    if (!pending || pending.size === 0) {
      return
    }
    const mounted = new Set(virtualItems.map((item) => item.key))
    let dropped = false
    for (const key of pending) {
      if (!mounted.has(key)) {
        virtualizer.itemSizeCache.delete(key)
        pending.delete(key)
        dropped = true
      }
    }
    if (dropped) {
      for (const key of pending) {
        virtualizer.itemSizeCache.delete(key)
      }
      pending.clear()
      virtualizer.measure()
    }
  }, [virtualItems, virtualizer])

  useLayoutEffect(
    () => () => {
      const swapped = virtualizerTranscriptKey.get(virtualizer) !== transcriptKey
      if (swapped) {
        const rows = outgoingSwapRows.get(virtualizer) ?? []
        outgoingSwapRows.delete(virtualizer)
        keepRows(rows.length > 0 ? { width: lastCommittedWidth.get(virtualizer), rows } : undefined)
        return
      }
      const shown = measuredRowsExcludingUnverifiedSeeds(virtualizer, virtualizer.getVirtualItems())
      keepRows(
        shown.length > 0 ? { width: scrollRef.current?.clientWidth, rows: shown } : undefined
      )
    },
    [keepRows, scrollRef, transcriptKey, virtualizer]
  )
}
