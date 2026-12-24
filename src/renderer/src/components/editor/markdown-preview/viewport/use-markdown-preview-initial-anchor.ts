import { useLayoutEffect, type RefObject } from 'react'
import type { ProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import type { MarkdownPreviewDocument } from '../document-worker/markdown-preview-document-types'
import { listenMarkdownPreviewUserScroll } from './markdown-preview-scroll-input'

const MAX_INITIAL_ANCHOR_ATTEMPTS = 30

/** Reveals the anchor a preview opened with, retrying while it renders until the user scrolls. */
export function useMarkdownPreviewInitialAnchor({
  rootRef,
  scrollMarks,
  lastAppliedInitialAnchorRef,
  initialAnchor,
  onInitialAnchorSettled,
  content,
  largeDocument,
  revealAnchor,
  scrollToAnchor
}: {
  rootRef: RefObject<HTMLDivElement | null>
  scrollMarks: ProgrammaticScrollMarks
  lastAppliedInitialAnchorRef: RefObject<string | null>
  initialAnchor: string | null
  onInitialAnchorSettled?: () => void
  content: string
  largeDocument: MarkdownPreviewDocument | null
  revealAnchor: (rawAnchor: string) => boolean
  scrollToAnchor: (rawAnchor: string) => boolean
}): void {
  useLayoutEffect(() => {
    if (!initialAnchor) {
      // Why: a cleared anchor ends that request, so asking for the same heading again reveals it again.
      lastAppliedInitialAnchorRef.current = null
      return
    }
    if (initialAnchor === lastAppliedInitialAnchorRef.current) {
      return
    }

    let frameId = 0
    let attempts = 0
    let stopListening: (() => void) | undefined

    const cancel = (): void => {
      window.cancelAnimationFrame(frameId)
      stopListening?.()
    }
    const settle = (): void => {
      cancel()
      onInitialAnchorSettled?.()
    }

    const tryRevealAnchor = (): void => {
      attempts += 1
      // Why: top fallback only on the last try, so a late id="top" still wins.
      const reveal = attempts < MAX_INITIAL_ANCHOR_ATTEMPTS ? revealAnchor : scrollToAnchor
      if (reveal(initialAnchor)) {
        lastAppliedInitialAnchorRef.current = initialAnchor
        settle()
        return
      }

      if (attempts < MAX_INITIAL_ANCHOR_ATTEMPTS) {
        frameId = window.requestAnimationFrame(tryRevealAnchor)
      } else {
        settle()
      }
    }

    if (rootRef.current) {
      stopListening = listenMarkdownPreviewUserScroll(rootRef.current, scrollMarks, () => {
        lastAppliedInitialAnchorRef.current = initialAnchor
        settle()
      })
    }
    tryRevealAnchor()
    return cancel
  }, [
    content,
    initialAnchor,
    largeDocument,
    lastAppliedInitialAnchorRef,
    onInitialAnchorSettled,
    revealAnchor,
    rootRef,
    scrollMarks,
    scrollToAnchor
  ])
}
