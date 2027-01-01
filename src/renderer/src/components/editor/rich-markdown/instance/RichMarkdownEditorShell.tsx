import { useLayoutEffect } from 'react'
import type React from 'react'
import type { Editor } from '@tiptap/react'
import { preserveRichMarkdownPositionOnResize } from '../viewport/rich-markdown-reading-position'
import { useRichMarkdownWidthToggle } from '../viewport/use-rich-markdown-width-toggle'

/** Owns the review rail's lagged width state, so applying it re-renders only this shell. */
export function RichMarkdownEditorShell({
  editor,
  editorFontZoomLevel,
  rootRef,
  onFocusLeave,
  scrollContainerRef,
  reviewRailExpanded,
  hasPageStarters = false,
  annotationPopoverFrom,
  children
}: {
  editor: Editor | null
  editorFontZoomLevel: number
  rootRef: (node: HTMLDivElement | null) => void
  onFocusLeave: (event: React.FocusEvent<HTMLDivElement>) => void
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
  reviewRailExpanded: boolean
  hasPageStarters?: boolean
  annotationPopoverFrom: number | undefined
  children: React.ReactNode
}): React.JSX.Element {
  // Why: a new draft holds its selection instead, beside the popover that keeps its opening top.
  const railExpanded = useRichMarkdownWidthToggle(
    reviewRailExpanded,
    editor,
    scrollContainerRef,
    annotationPopoverFrom
  )
  useLayoutEffect(() => {
    const container = scrollContainerRef.current
    // Observe the outer layout; the TOC and review rail already keep their own anchors.
    const layout = container?.closest<HTMLElement>('.rich-markdown-editor-layout')
    if (!editor || editor.isDestroyed || !container || !layout) {
      return
    }
    return preserveRichMarkdownPositionOnResize(editor, container, layout)
  }, [editor, scrollContainerRef])
  const style: React.CSSProperties & { '--editor-font-zoom-level': number } = {
    '--editor-font-zoom-level': editorFontZoomLevel
  }
  return (
    <div
      ref={rootRef}
      onBlur={onFocusLeave}
      className={`rich-markdown-editor-shell ${
        railExpanded ? 'has-rich-markdown-review-notes' : ''
      } ${hasPageStarters ? 'has-rich-markdown-page-starters' : ''}`.trim()}
      style={style}
    >
      {children}
    </div>
  )
}
