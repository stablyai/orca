import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import type { editor } from 'monaco-editor'
import { editorModelRegistry } from '@/lib/editor/monaco/editor-model-registry'
import { hasLayoutBox } from '@/lib/list-interaction/virtualized-hidden-row-measurement'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'

function findEditor(list: Element | null, key?: string): editor.ICodeEditor | undefined {
  const row = list?.querySelector(`[data-combined-diff-section-key="${CSS.escape(key ?? '')}"]`)
  const diffs = editorModelRegistry.get()?.editor.getDiffEditors()
  const diff = diffs?.find((candidate) => row?.contains(candidate.getContainerDomNode()))
  // Until the diff is computed, the editor shows the whole file.
  return diff?.getLineChanges() ? diff.getModifiedEditor() : undefined
}

/** A distance into a file is another line once the code above it wraps differently. This notes the first visible line before the width or Wrap changes, and works the distance out from it once no file got a new height for 150 ms. */
export function useCombinedDiffAnchorLine({
  diffWordWrap,
  hasSections,
  requestScrollRestore,
  scrollAnchorRef,
  scrollContainerRef,
  sectionHeights
}: {
  diffWordWrap: boolean | undefined
  hasSections: boolean
  requestScrollRestore: () => void
  scrollAnchorRef: RefObject<VirtualizedScrollAnchor>
  scrollContainerRef: RefObject<HTMLDivElement | null>
  sectionHeights: Record<number, number>
}): void {
  const timerRef = useRef(0)
  const settle = useCallback((): void => {
    window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      // Scrolling yourself records a new place, without a line.
      const anchor = scrollAnchorRef.current
      const line = anchor?.line
      const modified = line && findEditor(scrollContainerRef.current, anchor.key)
      if (!modified || !hasLayoutBox(modified.getContainerDomNode())) {
        return
      }
      delete anchor.line
      if (modified.getModel()?.getLineCount() === line.count) {
        const top = modified.getTopForLineNumber(line.number)
        const height = modified.getBottomForLineNumber(line.number) - top
        // A line cut off at the top wraps differently itself.
        anchor.offset = top + line.hidden * (line.hidden > 0 ? height / line.height : 1)
        requestScrollRestore()
      }
    }, 150)
  }, [requestScrollRestore, scrollAnchorRef, scrollContainerRef])
  const change = useCallback((): void => {
    const anchor = scrollAnchorRef.current
    const modified = findEditor(scrollContainerRef.current, anchor?.key)
    const count = modified?.getModel()?.getLineCount()
    if (anchor && !anchor.line && anchor.offset > 0 && modified && count) {
      let [number, last] = [1, count]
      while (number < last) {
        const middle = Math.floor((number + last) / 2)
        const isAbove = modified.getBottomForLineNumber(middle) <= anchor.offset
        ;[number, last] = isAbove ? [middle + 1, last] : [number, middle]
      }
      const top = modified.getTopForLineNumber(number)
      const height = modified.getBottomForLineNumber(number) - top
      anchor.line = { number, count, height, hidden: anchor.offset - top }
    }
    settle()
  }, [scrollAnchorRef, scrollContainerRef, settle])
  useEffect(settle, [settle, sectionHeights])
  useLayoutEffect(change, [change, diffWordWrap])
  useLayoutEffect(() => {
    // Made before the editors' own observers, so it still sees the old layout.
    const observer = new ResizeObserver(change)
    if (scrollContainerRef.current) {
      observer.observe(scrollContainerRef.current)
    }
    return () => {
      observer.disconnect()
      change()
      window.clearTimeout(timerRef.current)
    }
  }, [change, hasSections, scrollContainerRef])
}
