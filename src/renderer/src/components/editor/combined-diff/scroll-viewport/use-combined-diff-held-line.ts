import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { Virtualizer } from '@tanstack/react-virtual'
import type { editor } from 'monaco-editor'
import { editorModelRegistry } from '@/lib/editor/monaco/editor-model-registry'
import {
  VIRTUALIZED_SCROLL_ANCHOR_RECORD_EVENT,
  type VirtualizedScrollAnchor
} from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import { findLastUsed, trackLastUsed } from '../../../diff-comments/note-edit-focus'
import {
  findHeldDiffLine,
  findHeldScrollTop,
  followLayout,
  type HeldDiffLine
} from '../../diff/monaco-view/use-held-diff-line'

// Kept with the place, which outlives the list while its tab is hidden.
const heldLines = new WeakMap<NonNullable<VirtualizedScrollAnchor>, HeldDiffLine>()
// An editor starts over when its workspace is hidden.
const followed = new WeakMap<editor.IDiffEditor, VirtualizedScrollAnchor>()

function findDiff(list: Element, key: string): editor.IDiffEditor | undefined {
  const diffs = editorModelRegistry.get()?.editor.getDiffEditors()
  return diffs?.find((diff) => {
    const row = diff.getContainerDomNode().closest<HTMLElement>('[data-index]')
    return list.contains(row) && row?.dataset.combinedDiffSectionKey === key
  })
}

/** The list holds a distance into a file. While a new width or Wrap is laid out, this moves that distance along with what was used last, or else the first line in view. */
export function useCombinedDiffHeldLine({
  diffWordWrap,
  requestScrollRestore,
  scrollAnchorRef,
  scrollContainerRef,
  setSectionHeights,
  virtualizer
}: {
  diffWordWrap: boolean | undefined
  requestScrollRestore: () => void
  scrollAnchorRef: RefObject<VirtualizedScrollAnchor>
  scrollContainerRef: RefObject<HTMLDivElement | null>
  setSectionHeights: React.Dispatch<React.SetStateAction<Record<number, number>>>
  virtualizer: Virtualizer<HTMLDivElement, Element>
}): void {
  const hasSections = virtualizer.options.count > 0
  const viewHeightRef = useRef(0)
  const heldAnchorRef = useRef<VirtualizedScrollAnchor>(null)
  // A key in a note records the same place again while saved notes above it may still grow: the hold goes on.
  const keepHold = useCallback((): void => {
    const held = heldAnchorRef.current
    const now = scrollAnchorRef.current
    const list = scrollContainerRef.current
    if (
      held &&
      heldLines.has(held) &&
      now?.key === held.key &&
      Math.abs(now.offset - held.offset) < 1 &&
      list &&
      findLastUsed(list)?.closest('.orca-diff-comment-inline')
    ) {
      scrollAnchorRef.current = Object.assign(held, now)
    }
  }, [scrollAnchorRef, scrollContainerRef])
  const follow = useCallback((): void => {
    const list = scrollContainerRef.current
    const anchor = scrollAnchorRef.current
    const held = anchor && heldLines.get(anchor)
    const diff = list && held && findDiff(list, anchor.key)
    if (!diff || followed.get(diff) === anchor) {
      return
    }
    followed.set(diff, anchor)
    const modified = diff.getModifiedEditor()
    // The row's height and the list's place change in the same frame as the lines, or the code shakes.
    const put = (): void => {
      keepHold()
      const row = diff.getContainerDomNode().closest<HTMLElement>('[data-index]')
      if (row && scrollAnchorRef.current === anchor) {
        const index = virtualizer.indexFromElement(row)
        anchor.offset = findHeldScrollTop(modified, held) ?? anchor.offset
        flushSync(() => {
          setSectionHeights((heights) => ({ ...heights, [index]: modified.getContentHeight() }))
          requestScrollRestore()
        })
        // Its scroll event comes a frame later, and until then the next file would drop out.
        virtualizer.scrollOffset = list.scrollTop
        flushSync(() => virtualizer.resizeItem(index, row.offsetHeight))
        diff.layout()
        modified.render()
      }
    }
    followLayout(modified, put, () => {
      heldLines.delete(anchor)
      followed.delete(diff)
    })
  }, [
    keepHold,
    requestScrollRestore,
    scrollAnchorRef,
    scrollContainerRef,
    setSectionHeights,
    virtualizer
  ])
  const hold = useCallback((): void => {
    const list = scrollContainerRef.current
    // A hidden list has no height.
    viewHeightRef.current = list?.clientHeight || viewHeightRef.current
    keepHold()
    if (!list || !scrollAnchorRef.current || heldLines.has(scrollAnchorRef.current)) {
      return
    }
    // A hidden workspace rebuilds its note boxes, so the one used last is gone; the half-written note still counts.
    const last = findLastUsed(list)
    const used = last?.isConnected ? last : list.querySelector('.orca-diff-comment-inline textarea')
    const view = list.getBoundingClientRect()
    const usedTop = used?.getClientRects()[0]?.top ?? -Infinity
    if (used?.closest('.monaco-diff-editor') && usedTop >= view.top && usedTop < view.bottom) {
      // Like a press there: from now on the list holds the file it is in.
      used.dispatchEvent(new Event(VIRTUALIZED_SCROLL_ANCHOR_RECORD_EVENT, { bubbles: true }))
    }
    const anchor = scrollAnchorRef.current
    const modified = findDiff(list, anchor.key)?.getModifiedEditor()
    // The file's header sticks above its code, so its height drops out.
    const held = modified && findHeldDiffLine(modified, used, anchor.offset, viewHeightRef.current)
    if (held) {
      heldLines.set(anchor, held)
      heldAnchorRef.current = anchor
      follow()
    }
  }, [follow, keepHold, scrollAnchorRef, scrollContainerRef])
  useLayoutEffect(hold, [hold, diffWordWrap])
  useLayoutEffect(() => hold, [hold])
  // After a return to the tab the file's editor comes later than the list.
  useLayoutEffect(follow)
  useLayoutEffect(() => {
    // Made before the editors' own observers, so it still sees the old layout.
    const observer = new ResizeObserver(hold)
    if (scrollContainerRef.current) {
      trackLastUsed(scrollContainerRef.current)
      observer.observe(scrollContainerRef.current)
    }
    return () => observer.disconnect()
  }, [hasSections, hold, scrollContainerRef])
}
