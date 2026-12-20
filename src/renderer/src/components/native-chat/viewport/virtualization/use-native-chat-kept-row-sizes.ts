import { useNativeChatRowsHoldingLiftedViews } from '../../mcp-apps/native-chat-mcp-app-lifted-views'
import { useContext, useLayoutEffect, useMemo, useState } from 'react'
import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual'
import { measureExactRowElementHeight } from './use-native-chat-row-measure'
import {
  nativeChatPinnedRowIndexes,
  nativeChatTranscriptRange,
  type NativeChatWindowRange
} from './native-chat-pinned-rows'
import { hasNativeChatReadingPosition } from '../navigation/use-native-chat-reading-position'
import {
  NativeChatViewTabContext,
  useNativeChatViewMemory,
  type NativeChatViewTab
} from '../../pane/ownership/native-chat-view-memory'
import {
  createMermaidRowSizeTracker,
  type MermaidRowSizeTracker
} from './native-chat-mermaid-row-sizes'

const KEPT_ROW_SIZE_SETS = 1
type KeptRow = VirtualItem & { measuredWidth?: number }
export type KeptRowSizes = { width: number | undefined; rows: KeptRow[] }

type VirtualizerHandle = Virtualizer<HTMLDivElement, Element>

// Tracked per virtualizer instance outside React so slot swaps can seed kept heights before
// `getVirtualItems()` and row ref measurements run, avoiding forced layouts on first paint.
const virtualizerTranscriptKey = new WeakMap<VirtualizerHandle, string | undefined>()
const checkedTranscriptKey = new WeakMap<VirtualizerHandle, string | undefined>()
const pendingSeededWidths = new WeakMap<
  VirtualizerHandle,
  Map<VirtualItem['key'], number | undefined>
>()
const outgoingSwapRows = new WeakMap<VirtualizerHandle, KeptRow[]>()
const lastCommittedVirtualItems = new WeakMap<VirtualizerHandle, readonly VirtualItem[]>()
type RowSizeTracker = {
  mermaid: MermaidRowSizeTracker
  widths: Map<VirtualItem['key'], number>
  reflowedKey?: VirtualItem['key']
}
const rowSizeTrackers = new WeakMap<VirtualizerHandle, RowSizeTracker>()

function rowSizeTracker(instance: VirtualizerHandle): RowSizeTracker {
  let tracker = rowSizeTrackers.get(instance)
  if (!tracker) {
    tracker = { mermaid: createMermaidRowSizeTracker(), widths: new Map() }
    rowSizeTrackers.set(instance, tracker)
  }
  return tracker
}

export function mermaidDiagramCountChanged(
  instance: VirtualizerHandle,
  key: VirtualItem['key']
): boolean {
  return rowSizeTrackers.get(instance)?.mermaid.diagramCountChanged(key) === true
}

export function rowWidthChanged(instance: VirtualizerHandle, key: VirtualItem['key']): boolean {
  return rowSizeTrackers.get(instance)?.reflowedKey === key
}

export function retainMeasuredRowSizes(
  instance: VirtualizerHandle,
  keys: ReadonlySet<VirtualItem['key']>
): void {
  const tracker = rowSizeTrackers.get(instance)
  if (tracker) {
    tracker.mermaid.retain(keys)
    for (const key of tracker.widths.keys()) {
      if (!keys.has(key)) {
        tracker.widths.delete(key)
      }
    }
  }
}

function measuredRowsExcludingUnverifiedSeeds(
  virtualizer: VirtualizerHandle,
  items: readonly VirtualItem[]
): KeptRow[] {
  const pending = pendingSeededWidths.get(virtualizer)
  const widths = rowSizeTrackers.get(virtualizer)?.widths
  const rows: KeptRow[] = []
  for (const item of items) {
    // The committed range selects the keys; ResizeObserver may already have updated their sizes.
    const size = virtualizer.itemSizeCache.get(item.key)
    if (size !== undefined && !pending?.has(item.key)) {
      rows.push({ ...item, size, end: item.start + size, measuredWidth: widths?.get(item.key) })
    }
  }
  return rows
}

/** Reads the current tab's kept row heights across mounts and slot swaps. */
export function useNativeChatKeptRowSizesState(
  spacingScale: number,
  transcriptKey: string | undefined
): {
  kept: KeptRowSizes | undefined
  keepRows: (value: KeptRowSizes | undefined) => void
  swapping: boolean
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
  const swapping = keptState.key !== transcriptKey
  let kept = keptState.kept
  if (swapping) {
    kept = keptRows.saved
    setKeptState({ key: transcriptKey, kept })
  }
  const [initialMeasurementsCache] = useState(() => kept?.rows.slice() ?? [])
  return { kept, keepRows: keptRows.write, initialMeasurementsCache, swapping }
}

/**
 * Wraps TanStack's default `measureElement` to keep each row's exact height, retire each seeded key
 * only once it receives a visible ResizeObserver measurement, and track reflows that need
 * backward-scroll compensation.
 */
export function measureNativeChatRowElement(
  element: Element,
  entry: ResizeObserverEntry | undefined,
  instance: VirtualizerHandle
): number {
  const key = instance.options.getItemKey(instance.indexFromElement(element))
  const tracker = rowSizeTracker(instance)
  // TanStack calls resizeItem with this measurement before it processes the next row.
  tracker.reflowedKey = undefined
  const box = instance.options.useCachedMeasurements ? undefined : entry?.borderBoxSize[0]
  const width = box?.inlineSize ?? 0
  if (width > 0) {
    const pending = pendingSeededWidths.get(instance)
    const previous = tracker.widths.get(key) ?? pending?.get(key)
    if (previous !== undefined && previous !== width) {
      tracker.reflowedKey = key
    }
    tracker.widths.set(key, width)
    pending?.delete(key)
  }
  // TanStack rounds heights. A lost fraction changes the transcript's height as a row mounts, which
  // can move the end and unmount that row again, every frame.
  const size = box?.blockSize ?? measureExactRowElementHeight(element, entry, instance)
  tracker.mermaid.noteMeasurement(key, element, instance.itemSizeCache.get(key) !== size)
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
  const swapping = virtualizerTranscriptKey.has(virtualizer)
  if (swapping) {
    if (virtualizerTranscriptKey.get(virtualizer) === transcriptKey) {
      return
    }
    outgoingSwapRows.set(
      virtualizer,
      measuredRowsExcludingUnverifiedSeeds(
        virtualizer,
        lastCommittedVirtualItems.get(virtualizer) ?? []
      )
    )
    checkedTranscriptKey.delete(virtualizer)
    rowSizeTrackers.delete(virtualizer)
    virtualizer.itemSizeCache.clear()
    virtualizer.measurementsCache = kept?.rows.slice() ?? []
  }
  virtualizerTranscriptKey.set(virtualizer, transcriptKey)
  if (kept && kept.rows.length > 0) {
    const seeded = new Map<VirtualItem['key'], number | undefined>()
    for (const row of kept.rows) {
      if (swapping) {
        virtualizer.itemSizeCache.set(row.key, row.size)
      }
      seeded.set(row.key, row.measuredWidth)
    }
    pendingSeededWidths.set(virtualizer, seeded)
  } else {
    pendingSeededWidths.delete(virtualizer)
  }
}

export function useNativeChatWindowRange(
  count: number,
  revealIndex: number,
  newRowsMarkerIndex: number | undefined,
  transcriptKey: string | undefined,
  {
    scrollRef,
    itemKeys
  }: { scrollRef: React.RefObject<Element | null>; itemKeys: readonly string[] }
) {
  const tab = useContext(NativeChatViewTabContext)
  const pinned = useMemo(
    () => nativeChatPinnedRowIndexes({ count, revealIndex, newRowsMarkerIndex }),
    [count, revealIndex, newRowsMarkerIndex]
  )
  const drawn = useNativeChatRowsHoldingLiftedViews(pinned, scrollRef, itemKeys)
  return useMemo(() => createWindowRange(drawn, tab, transcriptKey), [drawn, tab, transcriptKey])
}

function createWindowRange(
  pinned: ReadonlySet<number>,
  tab: NativeChatViewTab | null,
  transcriptKey: string | undefined
) {
  let firstAtEnd: number | undefined
  return {
    rangeExtractor: (range: NativeChatWindowRange) =>
      nativeChatTranscriptRange(
        firstAtEnd === undefined
          ? range
          : { ...range, startIndex: firstAtEnd, endIndex: range.count - 1 },
        pinned
      ),
    // A visible swap follows the end in layout. Skip mounting rows for the outgoing offset first.
    items(virtualizer: VirtualizerHandle, followEnd: boolean): VirtualItem[] {
      if (
        !followEnd ||
        !outgoingSwapRows.has(virtualizer) ||
        checkedTranscriptKey.has(virtualizer) ||
        !tab ||
        !transcriptKey ||
        !virtualizer.scrollRect?.height ||
        virtualizer.isScrolling ||
        hasNativeChatReadingPosition(tab, transcriptKey)
      ) {
        return virtualizer.getVirtualItems()
      }
      const end = virtualizer.getTotalSize() + virtualizer.options.scrollMargin
      firstAtEnd = virtualizer.getVirtualItemForOffset(end - virtualizer.scrollRect.height)?.index
      try {
        return virtualizer.getVirtualItems()
      } finally {
        firstAtEnd = undefined
      }
    }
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
  virtualizer,
  virtualItems
}: {
  kept: KeptRowSizes | undefined
  keepRows: (value: KeptRowSizes | undefined) => void
  transcriptKey: string | undefined
  virtualizer: VirtualizerHandle
  virtualItems: readonly VirtualItem[]
}): void {
  // Widths come from the virtualizer's own scroll-element rect (set before this effect), never a layout read here.
  useLayoutEffect(() => {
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
    if (
      virtualizer.scrollRect?.width !== kept.width ||
      kept.rows.some((item) => !mounted.has(item.key))
    ) {
      pendingSeededWidths.delete(virtualizer)
      virtualizer.measure()
    }
  }, [kept, transcriptKey, virtualizer])

  // Keep the latest committed visible range so slot swaps save only visible rows, not full measured history.
  useLayoutEffect(() => {
    lastCommittedVirtualItems.set(virtualizer, virtualItems)
  }, [virtualItems, virtualizer])

  // Any seeded row that leaves the range before receiving a ResizeObserver measurement loses its kept size.
  useLayoutEffect(() => {
    const pending = pendingSeededWidths.get(virtualizer)
    if (!pending || pending.size === 0) {
      return
    }
    const mounted = new Set(virtualItems.map((item) => item.key))
    let dropped = false
    for (const key of pending.keys()) {
      if (!mounted.has(key)) {
        virtualizer.itemSizeCache.delete(key)
        pending.delete(key)
        dropped = true
      }
    }
    if (dropped) {
      for (const key of pending.keys()) {
        virtualizer.itemSizeCache.delete(key)
      }
      pending.clear()
      virtualizer.measure()
    }
  }, [virtualItems, virtualizer])

  useLayoutEffect(
    () => () => {
      const width = virtualizer.scrollRect?.width
      const swapped = virtualizerTranscriptKey.get(virtualizer) !== transcriptKey
      if (swapped) {
        const rows = outgoingSwapRows.get(virtualizer) ?? []
        outgoingSwapRows.delete(virtualizer)
        keepRows(rows.length > 0 ? { width, rows } : undefined)
        return
      }
      const shown = measuredRowsExcludingUnverifiedSeeds(virtualizer, virtualizer.getVirtualItems())
      keepRows(shown.length > 0 ? { width, rows: shown } : undefined)
    },
    [keepRows, transcriptKey, virtualizer]
  )
}
