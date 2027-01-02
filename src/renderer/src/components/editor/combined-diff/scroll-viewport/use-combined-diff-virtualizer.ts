import { useCallback, useLayoutEffect, useMemo } from 'react'
import type React from 'react'
import {
  elementScroll,
  useVirtualizer,
  type Range,
  type Virtualizer
} from '@tanstack/react-virtual'
import { recomputeOn } from '@/lib/recompute-on'
import type { ProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import { measureVirtualRowRetainingHiddenSize } from '@/lib/list-interaction/virtualized-hidden-row-measurement'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { getDiffSectionRowEstimatedHeight } from '../../diff/sections/diff-section-layout'
import { getCombinedDiffRenderRange } from './combined-diff-render-range'

const COMBINED_DIFF_OVERSCAN = 5

export function useCombinedDiffVirtualizer({
  generation,
  programmaticScrollMarks,
  renderedIndicesRef,
  rowKeys,
  scrollAnchorRef,
  scrollContainerRef,
  scrollMargin,
  scrollOffsetRef,
  sectionHeights,
  sections,
  sideBySide
}: {
  generation: number
  programmaticScrollMarks: ProgrammaticScrollMarks
  renderedIndicesRef: React.RefObject<Set<number>>
  rowKeys: readonly string[]
  scrollAnchorRef: React.RefObject<VirtualizedScrollAnchor>
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
  /** Height of the content above the rows. */
  scrollMargin: number
  scrollOffsetRef: React.RefObject<number>
  sectionHeights: Record<number, number>
  sections: DiffSection[]
  sideBySide: boolean
}): Virtualizer<HTMLDivElement, Element> {
  const estimateSize = useCallback(
    (index: number): number => {
      const section = sections[index]
      return section ? getDiffSectionRowEstimatedHeight(section, sectionHeights[index]) : 88
    },
    [sectionHeights, sections]
  )
  const rangeExtractor = useCallback(
    (range: Range) =>
      getCombinedDiffRenderRange(
        range,
        estimateSize,
        scrollContainerRef.current?.clientHeight ?? 0,
        sections.findIndex(({ key }) => key === scrollAnchorRef.current?.key)
      ),
    [estimateSize, scrollAnchorRef, scrollContainerRef, sections]
  )
  // Prebuild keys per section change because TanStack requests every key on each measurement pass.
  // Change callback identity with estimateSize so unmeasured rows re-estimate without dropping cached measurements.
  const getItemKey = useMemo(
    () =>
      recomputeOn(
        [estimateSize],
        () => (index: number) => rowKeys[index] ?? `${index}:${generation}`
      ),
    [estimateSize, generation, rowKeys]
  )
  const virtualizer = useVirtualizer({
    count: sections.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize,
    scrollMargin,
    // Retain visible heights while hidden rows measure zero so anchors survive reopening.
    measureElement: measureVirtualRowRetainingHiddenSize,
    // Offscreen Monaco sections render their full height; bound that work by pixels, too.
    rangeExtractor,
    overscan: COMBINED_DIFF_OVERSCAN,
    initialOffset: () => scrollOffsetRef.current,
    // Mark virtualizer scrolls so their events cannot be mistaken for user intent.
    scrollToFn: (offset, options, instance) => {
      const target = offset + (options.adjustments ?? 0)
      // Writing the current position emits no event; an unused mark could later claim a real user scroll.
      if (instance.scrollElement?.scrollTop !== target) {
        programmaticScrollMarks.mark(target)
      }
      elementScroll(offset, options, instance)
    },
    getItemKey
  })

  // Publish onscreen indices after commit so retry can read them without making render impure or depending on the virtualizer.
  const virtualItems = virtualizer.getVirtualItems()
  useLayoutEffect(() => {
    renderedIndicesRef.current = new Set(virtualItems.map((item) => item.index))
  }, [renderedIndicesRef, virtualItems])

  useLayoutEffect(() => {
    // Layout mode changes Monaco row heights; measure on mode changes rather than every section load.
    virtualizer.measure()
  }, [sideBySide, virtualizer])

  return virtualizer
}
