import { useLayoutEffect, useState } from 'react'
import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual'
import { useNativeChatViewMemory } from '../../pane/ownership/native-chat-view-memory'

const KEPT_ROW_SIZE_SETS = 1
export type KeptRowSizes = { width: number | undefined; rows: VirtualItem[] }

type VirtualizerHandle = Virtualizer<HTMLDivElement, Element>

// Tracked per virtualizer instance outside React so slot swaps can seed kept heights before
// `getVirtualItems()` and row ref measurements run, avoiding forced layouts on first paint.
const virtualizerTranscriptKey = new WeakMap<VirtualizerHandle, string | undefined>()
const outgoingSwapRows = new WeakMap<VirtualizerHandle, VirtualItem[]>()
const lastCommittedWidth = new WeakMap<VirtualizerHandle, number | undefined>()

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
    return
  }
  if (virtualizerTranscriptKey.get(virtualizer) === transcriptKey) {
    return
  }
  virtualizerTranscriptKey.set(virtualizer, transcriptKey)
  outgoingSwapRows.set(
    virtualizer,
    virtualizer.measurementsCache.filter((item) => virtualizer.itemSizeCache.has(item.key))
  )
  virtualizer.itemSizeCache.clear()
  virtualizer.measurementsCache = kept?.rows.slice() ?? []
  if (kept) {
    for (const row of kept.rows) {
      virtualizer.itemSizeCache.set(row.key, row.size)
    }
  }
}

/**
 * Validates kept heights before first paint and persists the outgoing chat's measured visible rows
 * on swap, hide, or unmount.
 */
export function useNativeChatKeptRowSizesEffects({
  kept,
  keepRows,
  transcriptKey,
  scrollRef,
  virtualizer
}: {
  kept: KeptRowSizes | undefined
  keepRows: (value: KeptRowSizes | undefined) => void
  transcriptKey: string | undefined
  scrollRef: React.RefObject<HTMLDivElement | null>
  virtualizer: VirtualizerHandle
}): void {
  useLayoutEffect(() => {
    const width = scrollRef.current?.clientWidth
    lastCommittedWidth.set(virtualizer, width)
    if (!kept) {
      return
    }
    // Before the first paint: drop kept heights unless every kept row mounted again at the same width.
    const mounted = new Set(virtualizer.getVirtualItems().map((item) => item.key))
    if (width !== kept.width || kept.rows.some((item) => !mounted.has(item.key))) {
      virtualizer.measure()
    }
  }, [kept, scrollRef, transcriptKey, virtualizer])

  useLayoutEffect(
    () => () => {
      const swapped = virtualizerTranscriptKey.get(virtualizer) !== transcriptKey
      if (swapped) {
        const rows = outgoingSwapRows.get(virtualizer) ?? []
        outgoingSwapRows.delete(virtualizer)
        keepRows(rows.length > 0 ? { width: lastCommittedWidth.get(virtualizer), rows } : undefined)
        return
      }
      const shown = virtualizer
        .getVirtualItems()
        .filter((item) => virtualizer.itemSizeCache.has(item.key))
      keepRows(
        shown.length > 0 ? { width: scrollRef.current?.clientWidth, rows: shown } : undefined
      )
    },
    [keepRows, scrollRef, transcriptKey, virtualizer]
  )
}
