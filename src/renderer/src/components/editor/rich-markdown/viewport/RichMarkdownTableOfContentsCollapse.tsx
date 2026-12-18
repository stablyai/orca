import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { Editor } from '@tiptap/react'
import { HorizontalCollapse } from '@/components/ui/collapse'
import { holdRichMarkdownReadingPosition } from './rich-markdown-reading-position'

export function RichMarkdownTableOfContentsCollapse({
  open,
  editor,
  scrollContainerRef,
  children
}: {
  open: boolean
  editor: Editor | null
  scrollContainerRef: RefObject<HTMLElement | null>
  children: ReactNode
}): React.JSX.Element {
  const [collapseOpen, setCollapseOpen] = useState(open)
  const releaseReadingPositionRef = useRef<(() => void) | undefined>(undefined)
  // oxlint-disable-next-line react-doctor/no-derived-state-effect -- Why: lags the panel one layout pass so the reading position is captured before its width change re-wraps text.
  useLayoutEffect(() => {
    if (collapseOpen === open) {
      return
    }
    releaseReadingPositionRef.current?.()
    const container = scrollContainerRef.current
    releaseReadingPositionRef.current =
      editor && !editor.isDestroyed && container
        ? holdRichMarkdownReadingPosition(editor.view, container)
        : undefined
    setCollapseOpen(open)
  }, [collapseOpen, editor, open, scrollContainerRef])
  useEffect(() => () => releaseReadingPositionRef.current?.(), [])

  return (
    <HorizontalCollapse open={collapseOpen} className="min-h-0" innerClassName="flex min-h-0">
      {children}
    </HorizontalCollapse>
  )
}
