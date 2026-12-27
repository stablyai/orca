import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { VirtualMarkdownPreviewNavigation } from '../viewport/use-markdown-preview-navigation'
import { revealMarkdownNavigationDetails } from '../../markdown/navigation/markdown-navigation-details'
import type { MarkdownPreviewDocument } from '../document-worker/markdown-preview-document-types'
import type { MarkdownPreviewFoundation } from '../surface/use-markdown-preview-foundation'
import {
  getMarkdownPreviewAnchorScrollTop,
  scrollMarkdownPreviewTo
} from '../viewport/markdown-preview-anchor-navigation'
import { listenMarkdownPreviewScrollInput } from '../viewport/markdown-preview-scroll-input'
import type { MarkdownPreviewAddReviewNoteKeyResult } from './markdown-preview-annotation-shortcut'

type Cursor = { index: number; offset: number }
type Move = { index: number; runs: number[]; open: boolean; cursor: Cursor | null }

function focusedBlock(body: HTMLElement | null) {
  return body?.querySelector<HTMLElement>('[data-annotation-focused]')
}

function blocksInRow(body: HTMLElement, index: number, virtual: boolean) {
  const row = virtual
    ? body.querySelector(`[data-preview-block-index="${index}"][data-preview-block-loaded]`)
    : body
  return row && [...row.querySelectorAll<HTMLElement>('[data-annotation-block-key]')]
}

export function useMarkdownPreviewBlockFocus({
  foundation,
  scrollCacheKey,
  enabled,
  largeNavigationRef,
  largeDocument
}: {
  foundation: MarkdownPreviewFoundation
  scrollCacheKey: string
  enabled: boolean
  largeNavigationRef?: RefObject<VirtualMarkdownPreviewNavigation | null>
  largeDocument: MarkdownPreviewDocument | null
}) {
  const {
    bodyRef,
    rootRef,
    renderedContent,
    canShowReviewTools,
    commentOwner,
    scrollMarks,
    activeAnnotationBlockKeyRef,
    setActiveAnnotationBlockKey,
    setAnnotationSelection
  } = foundation
  const available = enabled && canShowReviewTools && !!commentOwner
  const cursorRef = useRef<Cursor | null>(null)
  const pending = useRef<Move | null>(null)
  const [index, setIndex] = useState(-1)

  const clear = useLatestHandler(() => {
    if (!pending.current && !cursorRef.current) {
      return
    }
    focusedBlock(bodyRef.current)?.removeAttribute('data-annotation-focused')
    cursorRef.current = null
    pending.current = null
    setIndex(-1)
  })
  useLayoutEffect(() => {
    clear()
  }, [available, clear, renderedContent, largeDocument, scrollCacheKey])

  const cancelMove = useLatestHandler(() => {
    if (pending.current) {
      pending.current = null
      setIndex(cursorRef.current?.index ?? -1)
    }
  })
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!available || !largeDocument || !root) {
      return
    }
    return listenMarkdownPreviewScrollInput(root, cancelMove)
  }, [available, cancelMove, largeDocument, rootRef])

  // Walk actual review wrappers, including nested paragraphs and list items. An unmounted
  // virtual row uses the same reserved slot as a composer until its controls can be inspected.
  const onRowsReady = useLatestHandler(() => {
    const body = bodyRef.current
    const root = rootRef.current
    const move = pending.current
    if (!body || !root) {
      return
    }
    if (!move) {
      // Returning from a pinned draft can remount the same row with fresh nodes.
      const cursor = cursorRef.current
      if (cursor && !focusedBlock(body)) {
        const block = blocksInRow(body, cursor.index, !!largeDocument)?.[cursor.offset]
        if (block) {
          block.dataset.annotationFocused = 'true'
        }
      }
      return
    }
    if (!available || root !== document.activeElement || activeAnnotationBlockKeyRef.current) {
      clear()
      return
    }
    const count = largeDocument?.blocks.length ?? 1
    let next: HTMLElement | undefined
    // Clamp each run at the document edge before processing the opposite direction.
    while (move.runs.length) {
      const direction = Math.sign(move.runs[0])
      while (move.runs[0] && move.index >= 0 && move.index < count) {
        const blocks = blocksInRow(body, move.index, !!largeDocument)
        if (!blocks) {
          setIndex(move.index)
          return
        }
        if (blocks.length) {
          const from =
            move.cursor?.index === move.index
              ? move.cursor.offset
              : direction > 0
                ? -1
                : blocks.length
          const offset = Math.max(0, Math.min(blocks.length - 1, from + move.runs[0]))
          next = blocks[offset]
          move.cursor = { index: move.index, offset }
          move.runs[0] -= offset - from
        }
        if (move.runs[0]) {
          move.index += direction
        }
      }
      if (!move.cursor) {
        break
      }
      move.runs.shift()
      move.index = move.cursor.index
    }
    const cursor = move.cursor
    if (!cursor) {
      clear()
      return
    }
    // Skipping empty rows at an edge can unmount the last annotatable block.
    if (!next) {
      next = blocksInRow(body, cursor.index, !!largeDocument)?.[cursor.offset]
    }
    if (!next) {
      setIndex(cursor.index)
      return
    }
    pending.current = null
    cursorRef.current = cursor
    setIndex(largeDocument ? cursor.index : -1)
    focusedBlock(body)?.removeAttribute('data-annotation-focused')
    next.dataset.annotationFocused = 'true'
    revealMarkdownNavigationDetails(next)
    const viewport = root.getBoundingClientRect()
    const rect = next.getBoundingClientRect()
    if (rect.top < viewport.top + 12 || rect.bottom > viewport.bottom - 12) {
      if (largeDocument) {
        largeNavigationRef?.current?.annotation(cursor.index)
      } else {
        const top = getMarkdownPreviewAnchorScrollTop(
          root,
          next,
          rect.height > viewport.height ? 'start' : 'center'
        )
        scrollMarkdownPreviewTo(root, top, scrollMarks)
      }
    }
    if (move.open && window.getSelection()?.isCollapsed !== false) {
      const key = next.dataset.annotationBlockKey!
      activeAnnotationBlockKeyRef.current = key
      setAnnotationSelection(null)
      setActiveAnnotationBlockKey(key)
    }
  })

  const navigate = useLatestHandler((event: KeyboardEvent): boolean => {
    if (
      !available ||
      event.repeat ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      activeAnnotationBlockKeyRef.current
    ) {
      return false
    }
    if (event.key === 'Escape' && (cursorRef.current || pending.current)) {
      clear()
      return true
    }
    if (event.key !== 'j' && event.key !== 'k') {
      return false
    }
    const direction = event.key === 'j' ? 1 : -1
    const move = pending.current
    if (move) {
      if (!move.open) {
        const last = move.runs.length - 1
        if (last >= 0 && Math.sign(move.runs[last]) === direction) {
          move.runs[last] += direction
        } else {
          move.runs.push(direction)
        }
      }
      return true
    }
    const start = direction > 0 ? 0 : (largeDocument?.blocks.length ?? 1) - 1
    pending.current = {
      index: cursorRef.current?.index ?? start,
      runs: [direction],
      open: false,
      cursor: cursorRef.current
    }
    onRowsReady()
    return true
  })

  const openFocusedBlock = useLatestHandler((): MarkdownPreviewAddReviewNoteKeyResult => {
    if (available && pending.current) {
      pending.current.open = true
      return { action: 'consume' }
    }
    const blockKey = focusedBlock(bodyRef.current)?.dataset.annotationBlockKey
    if (available && cursorRef.current && blockKey) {
      return { action: 'open', blockKey, selectedText: undefined }
    }
    return { action: 'ignore' }
  })

  const virtualFocus = useMemo(() => ({ index, onRowsReady }), [index, onRowsReady])
  return { virtualFocus, navigate, openFocusedBlock }
}

export type MarkdownPreviewBlockFocus = ReturnType<
  typeof useMarkdownPreviewBlockFocus
>['virtualFocus']
