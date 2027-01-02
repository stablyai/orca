import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import type React from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import {
  useVirtualizedScrollAnchor,
  type VirtualizedScrollAnchor
} from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import {
  findVirtualizedDomScrollAnchor,
  getVirtualizedScrollAnchorForOffset
} from '@/lib/list-interaction/virtualized-scrolling/virtualized-scroll-anchor-recording'
import type { ProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import { hasLayoutBox } from '@/lib/list-interaction/virtualized-hidden-row-measurement'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { COMBINED_DIFF_ROW_SELECTOR } from './combined-diff-viewport'
import {
  rememberCombinedDiffView,
  type CombinedDiffViewLease
} from '../remember-view/combined-diff-view-cache'

export type CombinedDiffScrollAnchors = {
  holdToggledSection: (section: DiffSection) => void
  persistScrollAnchor: () => void
  scrollToSectionIndex: (index: number) => void
  recordVirtualScrollAnchor: (scrollTop: number) => void
  writeScrollAnchor: () => void
}

export function useCombinedDiffScrollAnchors({
  endDirectScrollInput,
  generation,
  hasDirectScrollInput,
  programmaticScrollMarks,
  requestScrollRestore,
  scrollAnchorRef,
  scrollContainerRef,
  scrollOffsetRef,
  scrollRestoreCount,
  sectionIndexByKey,
  sections,
  sectionsRef,
  sideBySide,
  structureRevision,
  totalSize,
  memoryLeaseRef,
  virtualizer
}: {
  endDirectScrollInput: () => void
  generation: number
  hasDirectScrollInput: () => boolean
  programmaticScrollMarks: ProgrammaticScrollMarks
  requestScrollRestore: () => void
  scrollAnchorRef: React.RefObject<VirtualizedScrollAnchor>
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
  scrollOffsetRef: React.RefObject<number>
  scrollRestoreCount: number
  sectionIndexByKey: ReadonlyMap<string, number>
  sections: DiffSection[]
  sectionsRef: React.RefObject<DiffSection[]>
  sideBySide: boolean
  structureRevision: number
  totalSize: number
  memoryLeaseRef: React.RefObject<CombinedDiffViewLease | null>
  virtualizer: Virtualizer<HTMLDivElement, Element>
}): CombinedDiffScrollAnchors {
  const getCombinedDiffSectionKey = useCallback((section: DiffSection): string => section.key, [])
  const getCombinedDiffSectionElementKey = useCallback(
    (element: Element): string | null =>
      element instanceof HTMLElement ? (element.dataset.combinedDiffSectionKey ?? null) : null,
    []
  )
  const recordVirtualScrollAnchor = useCallback(
    (scrollTop: number): void => {
      scrollAnchorRef.current = getVirtualizedScrollAnchorForOffset({
        allowNegativeOffset: true,
        getRowKey: getCombinedDiffSectionKey,
        rows: sectionsRef.current,
        scrollTop,
        virtualItems: virtualizer.getVirtualItems()
      })
    },
    [getCombinedDiffSectionKey, scrollAnchorRef, sectionsRef, virtualizer]
  )
  const writeScrollAnchor = useCallback((): void => {
    rememberCombinedDiffView(memoryLeaseRef.current, {
      scrollAnchor: scrollAnchorRef.current ?? undefined
    })
  }, [memoryLeaseRef, scrollAnchorRef])
  // Structural changes take hold of the place; measurements then keep it until the reader scrolls.
  const combinedDiffRestoreSignal = useMemo(
    () =>
      // Reload generations invalidate row heights; structureRevision captures those and collapse/key changes without full key joins.
      `${generation}|${sideBySide ? 'sbs' : 'inline'}|${scrollRestoreCount}|${structureRevision}`,
    [generation, scrollRestoreCount, sideBySide, structureRevision]
  )

  const placeHeldRef = useVirtualizedScrollAnchor({
    anchorRef: scrollAnchorRef,
    getItemElementKey: getCombinedDiffSectionElementKey,
    getRowKey: getCombinedDiffSectionKey,
    hasDirectScrollInput,
    holdAnchor: true,
    itemElementSelector: COMBINED_DIFF_ROW_SELECTOR,
    programmaticScrollMarks,
    recordAnchorOnCleanup: false,
    recordAnchorOnScroll: false,
    restoreOffsetOnAttach: false,
    restoreSignal: combinedDiffRestoreSignal,
    rowIndexByKey: sectionIndexByKey,
    rows: sections,
    scrollElementRef: scrollContainerRef,
    shouldSkipRestore: hasDirectScrollInput,
    scrollOffsetRef,
    totalSize,
    virtualizer
  })

  const collapseAnchorRef = useRef<VirtualizedScrollAnchor>(null)
  const holdToggledSection = useCallback(
    (section: DiffSection): void => {
      const anchor = scrollAnchorRef.current
      collapseAnchorRef.current = section.collapsed ? null : anchor
      if (!section.collapsed && anchor?.key === section.key) {
        // The offset points into the body being removed; restore would land on later sections.
        anchor.offset = Math.min(anchor.offset, 0)
      }
    },
    [scrollAnchorRef]
  )
  // Every commit: a collapsed row can mount and get its size over several of them.
  useLayoutEffect(() => {
    const anchor = scrollAnchorRef.current
    const container = scrollContainerRef.current
    if (!anchor || anchor !== collapseAnchorRef.current || !container || !hasLayoutBox(container)) {
      return
    }
    const row = container.querySelector(
      `[data-combined-diff-section-key="${CSS.escape(anchor.key)}"]`
    )
    if (row) {
      // The end of the list can stop a collapsed row short; hold where it is, or a longer list would move it.
      const offset = container.getBoundingClientRect().top - row.getBoundingClientRect().top
      anchor.offset = Math.min(anchor.offset, offset)
    }
  })

  const persistScrollAnchor = useCallback((): void => {
    const container = scrollContainerRef.current
    // While a new width is laid out, the place keeps its line.
    const anchor =
      container && !placeHeldRef.current && !scrollAnchorRef.current?.line
        ? findVirtualizedDomScrollAnchor<HTMLElement>({
            allowNegativeOffset: true,
            getItemElementKey: getCombinedDiffSectionElementKey,
            itemElementSelector: COMBINED_DIFF_ROW_SELECTOR,
            rowIndexByKey: sectionIndexByKey,
            scrollElement: container
          })
        : null
    if (anchor) {
      scrollAnchorRef.current = anchor
      placeHeldRef.current = true
    }
    writeScrollAnchor()
  }, [
    getCombinedDiffSectionElementKey,
    placeHeldRef,
    scrollAnchorRef,
    scrollContainerRef,
    sectionIndexByKey,
    writeScrollAnchor
  ])

  const scrollToSectionIndex = useCallback(
    (index: number): void => {
      const section = sectionsRef.current[index]
      if (!section) {
        return
      }
      endDirectScrollInput()
      scrollAnchorRef.current = { key: section.key, offset: 0 }
      requestScrollRestore()
    },
    [endDirectScrollInput, requestScrollRestore, scrollAnchorRef, sectionsRef]
  )

  return {
    holdToggledSection,
    persistScrollAnchor,
    recordVirtualScrollAnchor,
    scrollToSectionIndex,
    writeScrollAnchor
  }
}
