import { revealMarkdownNavigationDetails } from '../../markdown/navigation/markdown-navigation-details'
import type { MarkdownPreviewDocument } from '../document-worker/markdown-preview-document-types'
import type { VirtualMarkdownPreviewNavigation } from './use-markdown-preview-navigation'
import { useCallback, useEffect, type MutableRefObject } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { resolveMarkdownPreviewAddReviewNoteKey } from '../review/markdown-preview-annotation-shortcut'
import {
  findMarkdownPreviewAnchorElement,
  getMarkdownPreviewAnchorScrollTop,
  scrollMarkdownPreviewToTopAnchor
} from './markdown-preview-anchor-navigation'
import { cancelMarkdownPreviewEditorRevealFrames } from '../links/markdown-preview-editor-reveal'
import { clearMarkdownPreviewReviewTimers } from '../review/markdown-preview-review-timer-cleanup'
import { isMarkdownPreviewFindShortcut } from '../search/markdown-preview-search'
import { useMarkdownPreviewDomSearch } from '../search/use-markdown-preview-dom-search'
import type { MarkdownPreviewFoundation } from '../surface/use-markdown-preview-foundation'
import { useMarkdownPreviewBlockFocus } from '../review/use-markdown-preview-block-focus'
import { useMarkdownPreviewInitialAnchor } from './use-markdown-preview-initial-anchor'
import { useMarkdownPreviewScrollViewport } from './use-markdown-preview-scroll-viewport'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

export function useMarkdownPreviewViewport({
  foundation,
  scrollCacheKey,
  initialAnchor,
  onInitialAnchorSettled,
  content,
  markdownAnnotationsEnabled,
  largePreview = false,
  largeDocument = null,
  largeNavigationRef
}: {
  foundation: MarkdownPreviewFoundation
  scrollCacheKey: string
  initialAnchor: string | null
  onInitialAnchorSettled?: () => void
  content: string
  largePreview?: boolean
  largeDocument?: MarkdownPreviewDocument | null
  largeNavigationRef?: MutableRefObject<VirtualMarkdownPreviewNavigation | null>
  markdownAnnotationsEnabled: boolean
}) {
  const {
    rootRef,
    bodyRef,
    inputRef,
    matchesRef,
    scrollMarks,
    lastAppliedInitialAnchorRef,
    isSearchOpen,
    setIsSearchOpen,
    setQuery,
    matchCount,
    setActiveMatchIndex,
    keybindings,
    activeAnnotationBlockKeyRef,
    setAnnotationSelection,
    setActiveAnnotationBlockKey,
    reviewNotesCopiedResetTimerRef,
    copiedReviewNoteResetTimerRef,
    reviewNotesCopyMountedRef,
    attentionReviewCommentTimeoutRef,
    pendingReviewActionFrameIdsRef,
    pendingReviewActionTimeoutIdsRef,
    reviewActionFrameGenerationRef
  } = foundation

  useMarkdownPreviewScrollViewport({
    foundation,
    scrollCacheKey,
    restorePixels: !largePreview
  })

  const moveToMatch = useCallback(
    (direction: 1 | -1) => {
      const count = largePreview ? matchCount : matchesRef.current.length
      if (count === 0) {
        return
      }
      if (largePreview) {
        largeNavigationRef?.current?.search()
      }
      setActiveMatchIndex((cur) => {
        const base = cur >= 0 ? cur : direction === 1 ? -1 : 0
        return (base + direction + count) % count
      })
    },
    [largeNavigationRef, largePreview, matchCount, matchesRef, setActiveMatchIndex]
  )

  const openSearch = useCallback(() => {
    if (isSearchOpen) {
      inputRef.current?.focus()
      inputRef.current?.select()
    } else {
      setIsSearchOpen(true)
    }
  }, [inputRef, isSearchOpen, setIsSearchOpen])

  const closeSearch = useCallback(() => {
    setIsSearchOpen(false)
    setQuery('')
    setActiveMatchIndex(-1)
  }, [setActiveMatchIndex, setIsSearchOpen, setQuery])

  const clearReviewNotesCopiedResetTimer = useCallback((): void => {
    if (reviewNotesCopiedResetTimerRef.current !== null) {
      window.clearTimeout(reviewNotesCopiedResetTimerRef.current)
      reviewNotesCopiedResetTimerRef.current = null
    }
  }, [reviewNotesCopiedResetTimerRef])

  const clearCopiedReviewNoteResetTimer = useCallback((): void => {
    if (copiedReviewNoteResetTimerRef.current !== null) {
      window.clearTimeout(copiedReviewNoteResetTimerRef.current)
      copiedReviewNoteResetTimerRef.current = null
    }
  }, [copiedReviewNoteResetTimerRef])

  const cleanupPreviewSurfaceTimers = useCallback((): void => {
    reviewActionFrameGenerationRef.current += 1
    const reviewFrames = pendingReviewActionFrameIdsRef.current
    pendingReviewActionFrameIdsRef.current = []
    const reviewTimeouts = pendingReviewActionTimeoutIdsRef.current
    pendingReviewActionTimeoutIdsRef.current = []
    clearMarkdownPreviewReviewTimers(attentionReviewCommentTimeoutRef, reviewTimeouts)
    clearReviewNotesCopiedResetTimer()
    clearCopiedReviewNoteResetTimer()
    cancelMarkdownPreviewEditorRevealFrames({ current: reviewFrames })
  }, [
    attentionReviewCommentTimeoutRef,
    clearCopiedReviewNoteResetTimer,
    clearReviewNotesCopiedResetTimer,
    pendingReviewActionFrameIdsRef,
    pendingReviewActionTimeoutIdsRef,
    reviewActionFrameGenerationRef
  ])

  const setRootRef = useCallback(
    (node: HTMLDivElement | null) => {
      rootRef.current = node
      reviewNotesCopyMountedRef.current = node !== null
      if (node === null) {
        cleanupPreviewSurfaceTimers()
      }
    },
    [cleanupPreviewSurfaceTimers, reviewNotesCopyMountedRef, rootRef]
  )

  const revealAnchor = useCallback(
    (rawAnchor: string): boolean => {
      if (largePreview) {
        return largeNavigationRef?.current?.anchor(rawAnchor) ?? false
      }
      const container = rootRef.current
      const body = bodyRef.current
      if (!container || !body) {
        return false
      }

      const target = findMarkdownPreviewAnchorElement(body, rawAnchor)
      if (!target) {
        return false
      }

      revealMarkdownNavigationDetails(target)
      container.scrollTo({ top: getMarkdownPreviewAnchorScrollTop(container, target) })
      target.focus({ preventScroll: true })
      return true
    },
    [bodyRef, rootRef, largeNavigationRef, largePreview]
  )

  const scrollToAnchor = useCallback(
    // Why: HTML sends "#" to the top before matching ids; the outline reaches empty slugs via revealAnchor.
    (rawAnchor: string): boolean =>
      (rawAnchor !== '' && revealAnchor(rawAnchor)) ||
      scrollMarkdownPreviewToTopAnchor(rootRef.current, rawAnchor),
    [revealAnchor, rootRef]
  )

  const scrollToSourceLine = useCallback(
    (line: number): boolean =>
      largePreview ? (largeNavigationRef?.current?.sourceLine(line) ?? false) : false,
    [largeNavigationRef, largePreview]
  )

  const { virtualFocus, navigate, openFocusedBlock } = useMarkdownPreviewBlockFocus({
    foundation,
    scrollCacheKey,
    largeNavigationRef,
    enabled: markdownAnnotationsEnabled && (!largePreview || !!largeDocument),
    largeDocument
  })

  useMarkdownPreviewDomSearch(foundation, largePreview)

  useMarkdownPreviewInitialAnchor({
    rootRef,
    scrollMarks,
    lastAppliedInitialAnchorRef,
    initialAnchor,
    onInitialAnchorSettled,
    content,
    largeDocument,
    revealAnchor,
    scrollToAnchor
  })

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      const root = rootRef.current
      if (!root) {
        return
      }

      const target = event.target
      const targetInsidePreview = target instanceof Node && root.contains(target)

      if (
        isMarkdownPreviewFindShortcut(event, getShortcutPlatform(), keybindings) &&
        targetInsidePreview
      ) {
        event.preventDefault()
        event.stopPropagation()
        openSearch()
        return
      }

      const previewKey =
        target === root &&
        root === document.activeElement &&
        !event.defaultPrevented &&
        !isImeOwnedKeyboardEvent(event)
      const reviewNoteKey = resolveMarkdownPreviewAddReviewNoteKey({
        event,
        platform: getShortcutPlatform(),
        keybindings,
        targetInsidePreview,
        markdownAnnotationsEnabled,
        activeAnnotationBlockKey: activeAnnotationBlockKeyRef.current,
        root,
        selection: window.getSelection(),
        openFocusedBlock: previewKey ? openFocusedBlock : undefined
      })
      if (reviewNoteKey.action === 'consume') {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (reviewNoteKey.action === 'clear-stale-and-ignore') {
        activeAnnotationBlockKeyRef.current = null
        setActiveAnnotationBlockKey(null)
        return
      }
      if (reviewNoteKey.action === 'open') {
        event.preventDefault()
        event.stopPropagation()
        activeAnnotationBlockKeyRef.current = reviewNoteKey.blockKey
        setAnnotationSelection(
          reviewNoteKey.selectedText
            ? { blockKey: reviewNoteKey.blockKey, selectedText: reviewNoteKey.selectedText }
            : null
        )
        setActiveAnnotationBlockKey(reviewNoteKey.blockKey)
        return
      }

      if (previewKey && !(isSearchOpen && event.key === 'Escape') && navigate(event)) {
        event.preventDefault()
        event.stopPropagation()
        return
      }

      if (!isSearchOpen) {
        return
      }

      if (
        event.key === 'Escape' &&
        !isImeOwnedKeyboardEvent(event) &&
        (targetInsidePreview || target === inputRef.current)
      ) {
        event.preventDefault()
        event.stopPropagation()
        closeSearch()
        root.focus()
      }
    }

    addAppKeyListener('keydown', handleKeyDown)
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [
    activeAnnotationBlockKeyRef,
    navigate,
    openFocusedBlock,
    setAnnotationSelection,
    closeSearch,
    inputRef,
    isSearchOpen,
    keybindings,
    markdownAnnotationsEnabled,
    openSearch,
    rootRef,
    setActiveAnnotationBlockKey
  ])

  return {
    virtualFocus,
    moveToMatch,
    closeSearch,
    clearReviewNotesCopiedResetTimer,
    clearCopiedReviewNoteResetTimer,
    setRootRef,
    scrollToAnchor,
    scrollToSourceLine,
    navigateToTableOfContentsItem: revealAnchor
  }
}

export type MarkdownPreviewViewport = ReturnType<typeof useMarkdownPreviewViewport>
