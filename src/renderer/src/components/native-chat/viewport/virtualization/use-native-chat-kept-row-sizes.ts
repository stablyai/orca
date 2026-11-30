import { useLayoutEffect, useRef, useState } from 'react'
import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual'
import { useNativeChatViewMemory } from '../../pane/ownership/native-chat-view-memory'

const KEPT_ROW_SIZE_SETS = 1
export type KeptRowSizes = { width: number | undefined; rows: VirtualItem[] }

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

function resetVirtualizerKeptRowSizes(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  kept: KeptRowSizes | undefined
): void {
  virtualizer.itemSizeCache.clear()
  virtualizer.measurementsCache = kept?.rows.slice() ?? []
  if (kept) {
    for (const row of kept.rows) {
      virtualizer.itemSizeCache.set(row.key, row.size)
    }
  } else {
    virtualizer.measure()
  }
}

/**
 * Syncs kept row heights with the virtualizer on slot swaps and saves visible measured rows on leave.
 * Drops kept heights before first paint if width or mounted rows changed.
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
  virtualizer: Virtualizer<HTMLDivElement, Element>
}): void {
  const lastKeptKeyRef = useRef(transcriptKey)
  useLayoutEffect(() => {
    const swapped = lastKeptKeyRef.current !== transcriptKey
    lastKeptKeyRef.current = transcriptKey
    if (swapped) {
      resetVirtualizerKeptRowSizes(virtualizer, kept)
    }
    if (!kept) {
      return
    }
    // Before the first paint: drop kept heights unless every kept row mounted again at the same width.
    const mounted = new Set(virtualizer.getVirtualItems().map((item) => item.key))
    if (
      scrollRef.current?.clientWidth !== kept.width ||
      kept.rows.some((item) => !mounted.has(item.key))
    ) {
      virtualizer.measure()
    }
  }, [kept, scrollRef, transcriptKey, virtualizer])

  useLayoutEffect(
    () => () => {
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
