import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { Editor } from '@tiptap/react'
import { holdRichMarkdownReadingPosition } from './rich-markdown-reading-position'

/**
 * Returns `open`, applied only after the reading position (or an on-screen `anchorPos`) is held
 * through the width change it causes.
 */
export function useRichMarkdownWidthToggle(
  open: boolean,
  editor: Editor | null,
  scrollContainerRef: RefObject<HTMLElement | null>,
  anchorPos?: number
): boolean {
  const [appliedOpen, setAppliedOpen] = useState(open)
  const releaseReadingPositionRef = useRef<(() => void) | undefined>(undefined)
  // oxlint-disable-next-line react-doctor/no-derived-state-effect -- Why: lags one layout pass so the reading position is captured before the width change re-wraps text.
  useLayoutEffect(() => {
    if (appliedOpen === open) {
      return
    }
    releaseReadingPositionRef.current?.()
    const container = scrollContainerRef.current
    releaseReadingPositionRef.current =
      editor && !editor.isDestroyed && container
        ? holdRichMarkdownReadingPosition(editor.view, container, anchorPos)
        : undefined
    setAppliedOpen(open)
  }, [anchorPos, appliedOpen, editor, open, scrollContainerRef])
  useEffect(() => () => releaseReadingPositionRef.current?.(), [])
  return appliedOpen
}
